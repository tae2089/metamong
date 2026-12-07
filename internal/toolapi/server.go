// Package toolapi serves the Metamong canvas tools (render_ui, request_input)
// over loopback HTTP for the embedded Pi extension.
//
// Every request must carry "Authorization: Bearer <token>". The token is
// compared in constant time and never logged.
package toolapi

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"

	"github.com/tae2089/metamong/internal/surface"
)

// MaxRequestBodyBytes limits one HTTP request body. Larger requests get 413.
const MaxRequestBodyBytes = 8 << 20

// ErrEmptyToken is returned by NewHandler when the token is empty.
var ErrEmptyToken = errors.New("toolapi token is empty")

// ErrNilRenderer is returned by NewHandler when the renderer is nil.
var ErrNilRenderer = errors.New("toolapi renderer is nil")

// Renderer applies a render request to the canvas and returns the stored
// surface with its assigned revision.
type Renderer interface {
	Render(s surface.Surface) (surface.Surface, surface.Status, error)
}

var errInvalidInput = errors.New("invalid input")

// NewHandler returns an HTTP handler serving POST /api/render_ui and
// POST /api/request_input behind constant-time Bearer token auth.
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

	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/render_ui", func(w http.ResponseWriter, req *http.Request) {
		var in renderUIInput
		if !decodeJSONBody(w, req, &in) {
			return
		}
		out, err := handleRenderUI(r, in)
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("POST /api/request_input", func(w http.ResponseWriter, req *http.Request) {
		var in requestInputInput
		if !decodeJSONBody(w, req, &in) {
			return
		}
		out, err := handleRequestInput(req.Context(), r, inputs, in)
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, out)
	})
	return RequireToken(token, mux), nil
}

// RequireToken passes a request to next only when it carries
// "Authorization: Bearer <token>". Other requests get 401.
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

func decodeJSONBody(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, MaxRequestBodyBytes)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(dst); err != nil {
		if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
			writeJSONError(w, http.StatusRequestEntityTooLarge, "request body too large")
			return false
		}
		writeJSONError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeJSONError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

type renderUIInput struct {
	SurfaceID string       `json:"surface_id"`
	Kind      string       `json:"kind"`
	Title     string       `json:"title,omitempty"`
	Payload   any          `json:"payload"`
	Layout    *layoutInput `json:"layout,omitempty"`
	Page      *string      `json:"page,omitempty"`
	Display   *string      `json:"display,omitempty"`
}

type layoutInput struct {
	X int `json:"x"`
	Y int `json:"y"`
	W int `json:"w"`
	H int `json:"h"`
}

type renderUIOutput struct {
	SurfaceID string         `json:"surface_id"`
	Status    surface.Status `json:"status"`
}

func handleRenderUI(r Renderer, in renderUIInput) (renderUIOutput, error) {
	if !isRenderableKind(in.Kind) {
		return renderUIOutput{}, fmt.Errorf("%w: kind must be a2ui, vega-lite, whiteboard, table, kpi, kanban, diff, markdown, timeline, mermaid, logs, checklist, or calendar", errInvalidInput)
	}
	page, err := pageName(in.Page)
	if err != nil {
		return renderUIOutput{}, err
	}
	var display surface.Display
	if in.Display != nil {
		if *in.Display == "" {
			return renderUIOutput{}, fmt.Errorf("%w: display must be card or panel", errInvalidInput)
		}
		display = surface.Display(*in.Display)
	}
	var payload json.RawMessage
	if in.Payload != nil {
		b, err := json.Marshal(in.Payload)
		if err != nil {
			return renderUIOutput{}, fmt.Errorf("%w: encode payload: %w", surface.ErrInvalidSurface, err)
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
		Page:    page,
		Display: display,
	})
	if err != nil {
		return renderUIOutput{}, toolError("render_ui", err)
	}
	return renderUIOutput{SurfaceID: in.SurfaceID, Status: status}, nil
}

func isRenderableKind(kind string) bool {
	switch surface.Kind(kind) {
	case surface.KindA2UI, surface.KindVegaLite, surface.KindWhiteboard, surface.KindTable,
		surface.KindKPI, surface.KindKanban, surface.KindDiff, surface.KindMarkdown, surface.KindTimeline,
		surface.KindMermaid, surface.KindLogs, surface.KindChecklist, surface.KindCalendar:
		return true
	default:
		return false
	}
}

func pageName(page *string) (string, error) {
	if page == nil {
		return "", nil
	}
	if *page == "" {
		return "", fmt.Errorf("%w: page must be 1–40 characters", errInvalidInput)
	}
	return *page, nil
}

func toolError(tool string, err error) error {
	if errors.Is(err, surface.ErrInvalidSurface) || errors.Is(err, errInvalidInput) {
		return err
	}
	slog.Error("tool failed", "tool", tool, "err", err)
	return errors.New("render failed: internal error")
}
