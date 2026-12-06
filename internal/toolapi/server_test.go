package toolapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tae2089/metamong/internal/surface"
	"github.com/tae2089/metamong/internal/toolapi"
)

type fakeRenderer struct {
	mu       sync.Mutex
	store    *surface.Store
	rendered chan surface.Surface
}

func newFakeRenderer() *fakeRenderer {
	return &fakeRenderer{
		store:    surface.NewStore(),
		rendered: make(chan surface.Surface, 16),
	}
}

func (f *fakeRenderer) Render(s surface.Surface) (surface.Surface, surface.Status, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	stored, status, err := f.store.Upsert(s)
	if err != nil {
		return surface.Surface{}, "", err
	}
	f.rendered <- stored
	return stored, status, nil
}

type fakeNotifier struct {
	ch chan toolapi.InputClosed
}

func (n *fakeNotifier) InputClosed(c toolapi.InputClosed) {
	n.ch <- c
}

func TestHandler_AuthAndRenderUI(t *testing.T) {
	r := newFakeRenderer()
	inputs := toolapi.NewInputs(nil)
	h, err := toolapi.NewHandler("secret-token", r, inputs)
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()

	body := `{"surface_id":"chart1","kind":"vega-lite","title":"Sales","payload":{"mark":"bar","data":{"values":[{"a":1}]}}}`

	// Missing token -> 401
	noTokReq, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, srv.URL+"/api/render_ui", strings.NewReader(body))
	noTokReq.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(noTokReq)
	if err != nil {
		t.Fatalf("post without token: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("status without token = %d, want 401", resp.StatusCode)
	}

	// Valid token -> 200 created, then updated
	for _, wantStatus := range []string{"created", "updated"} {
		req, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, srv.URL+"/api/render_ui", strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer secret-token")
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("post render_ui: %v", err)
		}
		var out struct {
			SurfaceID string `json:"surface_id"`
			Status    string `json:"status"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
			t.Fatalf("decode response: %v", err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK || out.SurfaceID != "chart1" || out.Status != wantStatus {
			t.Fatalf("got status=%d out=%+v, want 200 chart1 %s", resp.StatusCode, out, wantStatus)
		}
	}

	// Invalid payload (url key in vega-lite) -> 400 with error message
	badBody := `{"surface_id":"chart2","kind":"vega-lite","payload":{"mark":"bar","data":{"url":"https://evil.example/x.json"}}}`
	req, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, srv.URL+"/api/render_ui", strings.NewReader(badBody))
	req.Header.Set("Authorization", "Bearer secret-token")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("post bad render_ui: %v", err)
	}
	var errOut struct {
		Error string `json:"error"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&errOut)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest || !strings.Contains(errOut.Error, "url") {
		t.Fatalf("bad payload status=%d err=%q, want 400 mentioning url", resp.StatusCode, errOut.Error)
	}
}

func TestHandler_RequestInputSubmitAndCancel(t *testing.T) {
	r := newFakeRenderer()
	notifier := &fakeNotifier{ch: make(chan toolapi.InputClosed, 4)}
	inputs := toolapi.NewInputs(notifier)
	h, err := toolapi.NewHandler("tok", r, inputs)
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()

	payload := map[string]any{
		"surface_id": "form1",
		"title":      "Order Form",
		"payload": []any{
			map[string]any{"version": "1.0", "createSurface": map[string]any{"surfaceId": "form1", "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"}},
		},
		"timeout_seconds": 30,
	}
	raw, _ := json.Marshal(payload)

	resCh := make(chan map[string]any, 1)
	go func() {
		req, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, srv.URL+"/api/request_input", bytes.NewReader(raw))
		req.Header.Set("Authorization", "Bearer tok")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			resCh <- map[string]any{"err": err.Error()}
			return
		}
		defer func() { _ = resp.Body.Close() }()
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		resCh <- out
	}()

	var rendered surface.Surface
	select {
	case rendered = <-r.rendered:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for form render")
	}

	if err := inputs.Submit(rendered.ID, rendered.Revision, map[string]any{"orderId": "ORD-1"}); err != nil {
		t.Fatalf("Submit: %v", err)
	}

	select {
	case out := <-resCh:
		if out["status"] != "submitted" {
			t.Fatalf("unexpected result: %+v", out)
		}
		vals, _ := out["values"].(map[string]any)
		if vals["orderId"] != "ORD-1" {
			t.Fatalf("unexpected values: %+v", vals)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for request_input response")
	}

	select {
	case closed := <-notifier.ch:
		if closed.SurfaceID != "form1" || closed.Status != toolapi.InputSubmitted {
			t.Fatalf("unexpected closed notification: %+v", closed)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for notifier")
	}
}
