// Package mcpserver serves the Metamong MCP tools over streamable HTTP.
//
// Every request must carry "Authorization: Bearer <token>". The token is
// compared in constant time and never logged.
package mcpserver

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/doodlincorp/metamong/internal/surface"
)

// ServerName is the MCP server name. Tool names seen by the agent are
// "mcp__<ServerName>__<tool>", which --allowedTools must match.
const ServerName = "metamong"

// MaxRequestBodyBytes limits one HTTP request body. Larger requests get 413.
const MaxRequestBodyBytes = 8 << 20

// ErrEmptyToken is returned by NewHandler when the token is empty.
var ErrEmptyToken = errors.New("mcp token is empty")

// ErrNilRenderer is returned by NewHandler when the renderer is nil.
var ErrNilRenderer = errors.New("mcp renderer is nil")

// Renderer applies a render request to the canvas and returns the stored
// surface with its assigned revision.
type Renderer interface {
	Render(s surface.Surface) (surface.Surface, surface.Status, error)
}

// errInvalidInput marks a tool argument the agent can fix. Its message is
// returned to the agent.
var errInvalidInput = errors.New("invalid input")

// NewHandler returns an HTTP handler that serves the MCP tools to clients
// that present token. Form submissions reach waiting request_input calls
// through inputs.
func NewHandler(token string, r Renderer, inputs *Inputs) (http.Handler, error) {
	if token == "" {
		return nil, ErrEmptyToken
	}
	if r == nil {
		return nil, ErrNilRenderer
	}
	if inputs == nil {
		return nil, ErrNilInputs
	}
	srv := mcp.NewServer(
		&mcp.Implementation{Name: ServerName, Version: "0.1.0"},
		&mcp.ServerOptions{Instructions: instructions},
	)
	mcp.AddTool(srv, &mcp.Tool{Name: "render_ui", Description: renderUIDescription}, renderUI(r))
	mcp.AddTool(srv, &mcp.Tool{Name: "request_input", Description: requestInputDescription}, requestInput(r, inputs))

	h := mcp.NewStreamableHTTPHandler(
		func(*http.Request) *mcp.Server { return srv },
		&mcp.StreamableHTTPOptions{MaxRequestBodyBytes: MaxRequestBodyBytes},
	)
	return RequireToken(token, h), nil
}

// RequireToken returns a handler that passes a request to next only when it
// carries "Authorization: Bearer <token>". Other requests get 401. The
// header is compared in constant time and never logged.
func RequireToken(token string, next http.Handler) http.Handler {
	want := []byte("Bearer " + token)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got := []byte(r.Header.Get("Authorization"))
		if subtle.ConstantTimeCompare(got, want) != 1 {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// instructions go into the agent's system prompt when it connects, so the
// agent knows from the start that it runs in Metamong (spec §5.0).
const instructions = `You are running inside Metamong, a desktop app. Next to this terminal the user sees a canvas that you draw on with this server's tools.

- When the user asks for a canvas, screen, UI, chart, graph, table or dashboard, draw it on the canvas with render_ui. Do not write HTML or other files for it, and do not draw it as text in the terminal.
- Use kind "vega-lite" for charts and kind "a2ui" for other screens.
- When you need values or a choice from the user, show a form on the canvas with request_input.
- The canvas is a 12-column grid. To put several cards side by side, place them with render_ui's layout.`

const renderUIDescription = `Draw or update one card (surface) on the Metamong canvas. Returns right after drawing.

kind "vega-lite": payload is a Vega-Lite spec object. Inline data only; external URLs are blocked.

kind "a2ui": payload is the full A2UI v1.0 message list for the surface:
- First message is createSurface, then updateComponents and updateDataModel.
- surfaceId in the messages must equal surface_id.
- catalogId is the basic catalog "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json", without Image, Video, AudioPlayer and the openUrl function. A surface that uses them shows an error on the card.
- Every message has "version": "1.0" (not "v1.0").
- Component ids are identifiers only (letters, digits, underscore). Hyphens such as "submit-label" are rejected.
- If any message fails validation, none of the list is applied.

layout (optional) places the card on the 12-column grid: {"x": column 0-11, "y": row 0-1000, "w": columns 2-12, "h": rows of 40px 2-40}, with x + w at most 12. Example: two charts side by side are {"x":0,"y":0,"w":6,"h":8} and {"x":6,"y":0,"w":6,"h":8}. Overlapping cards are pushed down. Without layout a new card goes full width at the bottom, and a redrawn card stays where it is. A layout the user set by dragging wins over yours.

Calling again with the same surface_id replaces that card. For A2UI the old surface is deleted and recreated, so form values typed so far are lost.`

type renderUIInput struct {
	SurfaceID string       `json:"surface_id" jsonschema:"card identifier; the same value replaces the existing card"`
	Kind      string       `json:"kind" jsonschema:"payload format: a2ui or vega-lite"`
	Title     string       `json:"title,omitempty" jsonschema:"card title shown as plain text"`
	Payload   any          `json:"payload" jsonschema:"A2UI v1.0 message list (kind a2ui) or Vega-Lite spec object (kind vega-lite)"`
	Layout    *layoutInput `json:"layout,omitempty" jsonschema:"card position on the 12-column canvas grid; omit to keep an existing card where it is (a new card goes full width at the bottom)"`
}

// layoutInput is the render_ui layout argument. Its fields have no
// omitempty, so the schema requires all four.
type layoutInput struct {
	X int `json:"x" jsonschema:"first column, 0-11"`
	Y int `json:"y" jsonschema:"first row from the top, 0-1000"`
	W int `json:"w" jsonschema:"width in columns, 2-12; x + w is at most 12"`
	H int `json:"h" jsonschema:"height in rows of 40px, 2-40"`
}

type renderUIOutput struct {
	SurfaceID string         `json:"surface_id"`
	Status    surface.Status `json:"status"`
}

func renderUI(r Renderer) mcp.ToolHandlerFor[renderUIInput, renderUIOutput] {
	return func(_ context.Context, _ *mcp.CallToolRequest, in renderUIInput) (*mcp.CallToolResult, renderUIOutput, error) {
		// A nil payload stays empty: json.Marshal(nil) is "null", which would
		// pass the "payload is required" check.
		var payload json.RawMessage
		if in.Payload != nil {
			b, err := json.Marshal(in.Payload)
			if err != nil {
				return nil, renderUIOutput{}, fmt.Errorf("%w: encode payload: %w", surface.ErrInvalidSurface, err)
			}
			payload = b
		}
		var layout *surface.Layout
		if in.Layout != nil {
			layout = &surface.Layout{X: in.Layout.X, Y: in.Layout.Y, W: in.Layout.W, H: in.Layout.H}
		}
		_, status, err := r.Render(surface.Surface{
			ID:      in.SurfaceID,
			Kind:    surface.Kind(in.Kind),
			Title:   in.Title,
			Payload: payload,
			Layout:  layout,
		})
		if err != nil {
			return nil, renderUIOutput{}, toolError("render_ui", err)
		}
		return nil, renderUIOutput{SurfaceID: in.SurfaceID, Status: status}, nil
	}
}

// toolError keeps the cause of a validation error so the agent can fix the
// call, and hides details of any other error.
func toolError(tool string, err error) error {
	if errors.Is(err, surface.ErrInvalidSurface) || errors.Is(err, errInvalidInput) {
		return err
	}
	slog.Error("tool failed", "tool", tool, "err", err)
	return errors.New("render failed: internal error")
}
