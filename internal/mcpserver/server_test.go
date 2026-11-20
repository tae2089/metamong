package mcpserver_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/doodlincorp/metamong/internal/mcpserver"
	"github.com/doodlincorp/metamong/internal/surface"
)

const testToken = "test-token-0123456789abcdef0123456789abcdef"

type fakeRenderer struct {
	mu   sync.Mutex
	got  []surface.Surface
	err  error
	stat surface.Status
}

func (f *fakeRenderer) Render(s surface.Surface) (surface.Surface, surface.Status, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.got = append(f.got, s)
	if f.err != nil {
		return surface.Surface{}, "", f.err
	}
	s.Revision = uint64(len(f.got))
	if f.stat == "" {
		return s, surface.StatusCreated, nil
	}
	return s, f.stat, nil
}

// validatingRenderer rejects surfaces with the real store and records what
// reached it.
type validatingRenderer struct{ fakeRenderer }

func (v *validatingRenderer) Render(s surface.Surface) (surface.Surface, surface.Status, error) {
	if _, _, err := surface.NewStore().Upsert(s); err != nil {
		return surface.Surface{}, "", fmt.Errorf("render surface: %w", err)
	}
	return v.fakeRenderer.Render(s)
}

func (f *fakeRenderer) rendered() []surface.Surface {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]surface.Surface(nil), f.got...)
}

type bearer struct {
	token string
	next  http.RoundTripper
}

func (b bearer) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.token)
	return b.next.RoundTrip(r)
}

func newServer(t *testing.T, r mcpserver.Renderer) *httptest.Server {
	t.Helper()
	h, err := mcpserver.NewHandler(testToken, r, mcpserver.NewInputs(&fakeNotifier{}))
	if err != nil {
		t.Fatalf("NewHandler() error = %v", err)
	}
	return serve(t, h)
}

func serve(t *testing.T, h http.Handler) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return srv
}

func connectHandler(t *testing.T, h http.Handler) *mcp.ClientSession {
	t.Helper()
	return connect(t, serve(t, h))
}

func connect(t *testing.T, srv *httptest.Server) *mcp.ClientSession {
	t.Helper()
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "0"}, nil)
	transport := &mcp.StreamableClientTransport{
		Endpoint:   srv.URL,
		HTTPClient: &http.Client{Transport: bearer{token: testToken, next: http.DefaultTransport}},
		MaxRetries: -1,
	}
	cs, err := client.Connect(context.Background(), transport, nil)
	if err != nil {
		t.Fatalf("Connect() error = %v", err)
	}
	t.Cleanup(func() { _ = cs.Close() })
	return cs
}

func TestNewHandler_RejectsMissingDependencies(t *testing.T) {
	inputs := mcpserver.NewInputs(&fakeNotifier{})
	if _, err := mcpserver.NewHandler("", &fakeRenderer{}, inputs); !errors.Is(err, mcpserver.ErrEmptyToken) {
		t.Errorf("NewHandler(empty token) error = %v, want ErrEmptyToken", err)
	}
	if _, err := mcpserver.NewHandler(testToken, nil, inputs); !errors.Is(err, mcpserver.ErrNilRenderer) {
		t.Errorf("NewHandler(nil renderer) error = %v, want ErrNilRenderer", err)
	}
}

func TestHandler_ListTools_IncludesRenderUI(t *testing.T) {
	cs := connect(t, newServer(t, &fakeRenderer{}))

	res, err := cs.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatalf("ListTools() error = %v", err)
	}
	for _, tool := range res.Tools {
		if tool.Name == "render_ui" {
			return
		}
	}
	t.Errorf("ListTools() has no render_ui; --allowedTools mcp__metamong__render_ui depends on it")
}

func TestHandler_ServeHTTP_RejectsMissingOrWrongToken(t *testing.T) {
	srv := newServer(t, &fakeRenderer{})
	init := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"x","version":"0"}}}`

	tests := []struct {
		name   string
		header string
	}{
		{name: "missing", header: ""},
		{name: "wrong", header: "Bearer wrong-token"},
		{name: "no scheme", header: testToken},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, srv.URL, strings.NewReader(init))
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Accept", "application/json, text/event-stream")
			if tt.header != "" {
				req.Header.Set("Authorization", tt.header)
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			_ = resp.Body.Close()
			if resp.StatusCode != http.StatusUnauthorized {
				t.Errorf("ServeHTTP() status = %d, want %d", resp.StatusCode, http.StatusUnauthorized)
			}
		})
	}
}

func TestHandler_RenderUI_RendersSurfaceAndReturnsStatus(t *testing.T) {
	renderer := &fakeRenderer{stat: surface.StatusUpdated}
	cs := connect(t, newServer(t, renderer))

	res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{
		Name: "render_ui",
		Arguments: map[string]any{
			"surface_id": "sales",
			"kind":       "vega-lite",
			"title":      "Sales",
			"payload":    map[string]any{"mark": "bar"},
		},
	})
	if err != nil {
		t.Fatalf("CallTool() error = %v", err)
	}
	if res.IsError {
		t.Fatalf("CallTool() IsError = true, content = %v", textOf(res))
	}

	var out struct {
		SurfaceID string `json:"surface_id"`
		Status    string `json:"status"`
	}
	raw, _ := json.Marshal(res.StructuredContent)
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("structured content %s: %v", raw, err)
	}
	if out.SurfaceID != "sales" || out.Status != "updated" {
		t.Errorf("result = %+v, want {sales updated}", out)
	}

	got := renderer.rendered()
	if len(got) != 1 {
		t.Fatalf("rendered %d surfaces, want 1", len(got))
	}
	s := got[0]
	if s.ID != "sales" || s.Kind != surface.KindVegaLite || s.Title != "Sales" {
		t.Errorf("rendered surface = %+v", s)
	}
	if !jsonEqual(t, s.Payload, `{"mark":"bar"}`) {
		t.Errorf("rendered payload = %s, want {\"mark\":\"bar\"}", s.Payload)
	}
}

func TestHandler_RenderUI_PassesLayout(t *testing.T) {
	renderer := &validatingRenderer{}
	cs := connect(t, newServer(t, renderer))

	res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{
		Name: "render_ui",
		Arguments: map[string]any{
			"surface_id": "sales",
			"kind":       "vega-lite",
			"payload":    map[string]any{"mark": "bar"},
			"layout":     map[string]any{"x": 6, "y": 0, "w": 6, "h": 8},
		},
	})
	if err != nil {
		t.Fatalf("CallTool() error = %v", err)
	}
	if res.IsError {
		t.Fatalf("CallTool() IsError = true, content = %v", textOf(res))
	}
	got := renderer.rendered()
	want := surface.Layout{X: 6, Y: 0, W: 6, H: 8}
	if len(got) != 1 || got[0].Layout == nil || *got[0].Layout != want {
		t.Fatalf("rendered = %+v, want layout %+v", got, want)
	}
}

func TestHandler_RenderUI_NoLayoutLeavesItUnset(t *testing.T) {
	renderer := &fakeRenderer{}
	cs := connect(t, newServer(t, renderer))

	res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{
		Name:      "render_ui",
		Arguments: map[string]any{"surface_id": "sales", "kind": "vega-lite", "payload": map[string]any{"mark": "bar"}},
	})
	if err != nil || res.IsError {
		t.Fatalf("CallTool() = %v, %v", res, err)
	}
	if got := renderer.rendered(); len(got) != 1 || got[0].Layout != nil {
		t.Fatalf("rendered = %+v, want no layout", got)
	}
}

func TestHandler_RenderUI_AcceptsPageAndPanelDisplay(t *testing.T) {
	renderer := &validatingRenderer{}
	cs := connect(t, newServer(t, renderer))
	for _, args := range []map[string]any{{"page": "Orders"}, {"display": "panel"}} {
		args["surface_id"] = "sales"
		args["kind"] = "vega-lite"
		args["payload"] = map[string]any{"mark": "bar"}
		res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "render_ui", Arguments: args})
		if err != nil || res.IsError {
			t.Fatalf("CallTool() = %v, %v", res, err)
		}
	}
	got, err := json.Marshal(renderer.rendered())
	if err != nil || !strings.Contains(string(got), `"page":"Orders"`) || !strings.Contains(string(got), `"display":"panel"`) {
		t.Fatalf("rendered = %s, %v", got, err)
	}
}

func TestHandler_RenderUI_AcceptsA2UIMessageList(t *testing.T) {
	renderer := &fakeRenderer{}
	cs := connect(t, newServer(t, renderer))

	res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{
		Name: "render_ui",
		Arguments: map[string]any{
			"surface_id": "form",
			"kind":       "a2ui",
			"payload":    []any{map[string]any{"version": "1.0"}},
		},
	})
	if err != nil {
		t.Fatalf("CallTool() error = %v", err)
	}
	if res.IsError {
		t.Fatalf("CallTool() IsError = true, content = %v", textOf(res))
	}
	got := renderer.rendered()
	if len(got) != 1 || !jsonEqual(t, got[0].Payload, `[{"version":"1.0"}]`) {
		t.Errorf("rendered = %+v", got)
	}
}

func TestHandler_RenderUI_InvalidInputIsToolErrorWithCause(t *testing.T) {
	renderer := &validatingRenderer{}
	cs := connect(t, newServer(t, renderer))

	tests := []struct {
		name  string
		args  map[string]any
		cause string
	}{
		{
			name:  "unknown kind",
			args:  map[string]any{"surface_id": "x", "kind": "pie", "payload": map[string]any{}},
			cause: `unknown kind "pie"`,
		},
		{
			name:  "null payload",
			args:  map[string]any{"surface_id": "x", "kind": "vega-lite", "payload": nil},
			cause: "payload is required",
		},
		{
			name:  "a2ui payload that is a string",
			args:  map[string]any{"surface_id": "x", "kind": "a2ui", "payload": "createSurface"},
			cause: "a2ui payload must be a JSON array",
		},
		{
			name:  "a2ui payload that is an object",
			args:  map[string]any{"surface_id": "x", "kind": "a2ui", "payload": map[string]any{"version": "1.0"}},
			cause: "a2ui payload must be a JSON array",
		},
		{
			name:  "null page",
			args:  map[string]any{"surface_id": "x", "kind": "a2ui", "payload": []any{}, "page": nil},
			cause: "page",
		},
		{
			name:  "null display",
			args:  map[string]any{"surface_id": "x", "kind": "a2ui", "payload": []any{}, "display": nil},
			cause: "display",
		},
		{
			name:  "page too long",
			args:  map[string]any{"surface_id": "x", "kind": "a2ui", "payload": []any{}, "page": strings.Repeat("한", 41)},
			cause: "page",
		},
		{
			name:  "page with surrounding whitespace",
			args:  map[string]any{"surface_id": "x", "kind": "a2ui", "payload": []any{}, "page": " Orders "},
			cause: "page",
		},
		{
			name:  "page with a control character",
			args:  map[string]any{"surface_id": "x", "kind": "a2ui", "payload": []any{}, "page": "Or\x00ders"},
			cause: "page",
		},
		{
			name:  "vega-lite payload with an external url",
			args:  map[string]any{"surface_id": "x", "kind": "vega-lite", "payload": map[string]any{"data": map[string]any{"url": "https://example.com/d.csv"}, "mark": "bar"}},
			cause: "data.url",
		},
		{
			name:  "vega-lite payload that is not an object",
			args:  map[string]any{"surface_id": "x", "kind": "vega-lite", "payload": []any{map[string]any{"mark": "bar"}}},
			cause: "object",
		},
		{
			name:  "layout past the right edge",
			args:  map[string]any{"surface_id": "x", "kind": "a2ui", "payload": []any{}, "layout": map[string]any{"x": 11, "y": 0, "w": 2, "h": 8}},
			cause: "layout.x + layout.w",
		},
		{
			name:  "layout without h",
			args:  map[string]any{"surface_id": "x", "kind": "a2ui", "payload": []any{}, "layout": map[string]any{"x": 0, "y": 0, "w": 6}},
			cause: `missing properties: ["h"]`,
		},
		{
			name:  "layout with a fraction",
			args:  map[string]any{"surface_id": "x", "kind": "a2ui", "payload": []any{}, "layout": map[string]any{"x": 0.5, "y": 0, "w": 6, "h": 8}},
			cause: `layout/properties/x`,
		},
		{
			name:  "missing surface_id",
			args:  map[string]any{"kind": "a2ui", "payload": []any{}},
			cause: "surface_id",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "render_ui", Arguments: tc.args})
			if err != nil {
				t.Fatalf("CallTool() error = %v", err)
			}
			if !res.IsError {
				t.Fatal("CallTool() IsError = false, want true")
			}
			if text := textOf(res); !strings.Contains(text, tc.cause) {
				t.Errorf("error text = %q, want it to contain %q", text, tc.cause)
			}
		})
	}
	if got := renderer.rendered(); len(got) != 0 {
		t.Errorf("rendered = %+v, want nothing stored for rejected input", got)
	}
}

func TestHandler_RenderUI_InternalErrorHidesDetails(t *testing.T) {
	cs := connect(t, newServer(t, &fakeRenderer{err: errors.New("open /Users/secret/path: denied")}))

	res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{
		Name:      "render_ui",
		Arguments: map[string]any{"surface_id": "x", "kind": "vega-lite", "payload": map[string]any{}},
	})
	if err != nil {
		t.Fatalf("CallTool() error = %v", err)
	}
	if !res.IsError {
		t.Fatal("CallTool() IsError = false, want true")
	}
	text := textOf(res)
	if strings.Contains(text, "/Users/secret") {
		t.Errorf("error text = %q leaks internal details", text)
	}
	if !strings.Contains(text, "render failed") {
		t.Errorf("error text = %q, want a generic render failure", text)
	}
}

func TestHandler_ServeHTTP_RejectsOversizedBody(t *testing.T) {
	srv := newServer(t, &fakeRenderer{})
	body := bytes.Repeat([]byte(" "), mcpserver.MaxRequestBodyBytes+1)

	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, srv.URL, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+testToken)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Errorf("ServeHTTP() status = %d, want %d", resp.StatusCode, http.StatusRequestEntityTooLarge)
	}
}

func textOf(res *mcp.CallToolResult) string {
	var b strings.Builder
	for _, c := range res.Content {
		if tc, ok := c.(*mcp.TextContent); ok {
			b.WriteString(tc.Text)
		}
	}
	return b.String()
}

func jsonEqual(t *testing.T, got json.RawMessage, want string) bool {
	t.Helper()
	var a, b any
	if err := json.Unmarshal(got, &a); err != nil {
		t.Fatalf("unmarshal %s: %v", got, err)
	}
	if err := json.Unmarshal([]byte(want), &b); err != nil {
		t.Fatal(err)
	}
	ab, _ := json.Marshal(a)
	bb, _ := json.Marshal(b)
	return bytes.Equal(ab, bb)
}

func TestHandler_Initialize_InstructsAgentAboutCanvas(t *testing.T) {
	cs := connect(t, newServer(t, &fakeRenderer{}))

	got := cs.InitializeResult().Instructions
	for _, want := range []string{"Metamong", "canvas", "render_ui", "request_input", "vega-lite", "a2ui", "layout"} {
		if !strings.Contains(got, want) {
			t.Errorf("Instructions missing %q; the agent learns it runs in Metamong from them\ngot: %q", want, got)
		}
	}
}

func TestHandler_Initialize_LimitsAPIButtonsToConfirmedOperations(t *testing.T) {
	cs := connect(t, newServer(t, &fakeRenderer{}))

	got := cs.InitializeResult().Instructions
	// spec §5.0: an API button only for an operation the user or trusted
	// registration info confirmed, never a guessed one.
	for _, want := range []string{"metamong_api", "Only offer", "trusted registration", "Do not guess"} {
		if !strings.Contains(got, want) {
			t.Errorf("Instructions missing %q\ngot: %q", want, got)
		}
	}
}
