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

func TestHandler_RenderUIWhiteboard(t *testing.T) {
	r := newFakeRenderer()
	inputs := toolapi.NewInputs(nil)
	h, err := toolapi.NewHandler("secret-token", r, inputs)
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()

	// Valid whiteboard -> 200 created
	wbBody := `{"surface_id":"wb1","kind":"whiteboard","title":"Diagram","payload":{"elements":[{"id":"n1","type":"rect","x":20,"y":20,"w":120,"h":60,"label":"API"}]}}`
	wbReq, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, srv.URL+"/api/render_ui", strings.NewReader(wbBody))
	wbReq.Header.Set("Authorization", "Bearer secret-token")
	wbReq.Header.Set("Content-Type", "application/json")
	wbResp, err := http.DefaultClient.Do(wbReq)
	if err != nil {
		t.Fatalf("post whiteboard render_ui: %v", err)
	}
	var wbOut struct {
		SurfaceID string `json:"surface_id"`
		Status    string `json:"status"`
	}
	if err := json.NewDecoder(wbResp.Body).Decode(&wbOut); err != nil {
		t.Fatalf("decode whiteboard response: %v", err)
	}
	_ = wbResp.Body.Close()
	if wbResp.StatusCode != http.StatusOK || wbOut.SurfaceID != "wb1" || wbOut.Status != "created" {
		t.Fatalf("whiteboard status=%d out=%+v, want 200 wb1 created", wbResp.StatusCode, wbOut)
	}

	// Invalid whiteboard payload (non-array elements) -> 400
	badWBBody := `{"surface_id":"wb2","kind":"whiteboard","payload":{"elements":{}}}`
	badWBReq, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, srv.URL+"/api/render_ui", strings.NewReader(badWBBody))
	badWBReq.Header.Set("Authorization", "Bearer secret-token")
	badWBReq.Header.Set("Content-Type", "application/json")
	badWBResp, err := http.DefaultClient.Do(badWBReq)
	if err != nil {
		t.Fatalf("post bad whiteboard render_ui: %v", err)
	}
	_ = badWBResp.Body.Close()
	if badWBResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("bad whiteboard status=%d, want 400", badWBResp.StatusCode)
	}
}

func TestHandler_RenderUITable(t *testing.T) {
	r := newFakeRenderer()
	inputs := toolapi.NewInputs(nil)
	h, err := toolapi.NewHandler("secret-token", r, inputs)
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()

	// Valid table -> 200 created
	tblBody := `{"surface_id":"tbl1","kind":"table","title":"Users","payload":{"columns":[{"key":"name","label":"Name"}],"rows":[{"name":"Alice","url":"https://example.com"}]}}`
	tblReq, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, srv.URL+"/api/render_ui", strings.NewReader(tblBody))
	tblReq.Header.Set("Authorization", "Bearer secret-token")
	tblReq.Header.Set("Content-Type", "application/json")
	tblResp, err := http.DefaultClient.Do(tblReq)
	if err != nil {
		t.Fatalf("post table render_ui: %v", err)
	}
	var tblOut struct {
		SurfaceID string `json:"surface_id"`
		Status    string `json:"status"`
	}
	if err := json.NewDecoder(tblResp.Body).Decode(&tblOut); err != nil {
		t.Fatalf("decode table response: %v", err)
	}
	_ = tblResp.Body.Close()
	if tblResp.StatusCode != http.StatusOK || tblOut.SurfaceID != "tbl1" || tblOut.Status != "created" {
		t.Fatalf("table status=%d out=%+v, want 200 tbl1 created", tblResp.StatusCode, tblOut)
	}

	// Invalid table payload (missing rows) -> 400
	badTblBody := `{"surface_id":"tbl2","kind":"table","payload":{"columns":[]}}`
	badTblReq, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, srv.URL+"/api/render_ui", strings.NewReader(badTblBody))
	badTblReq.Header.Set("Authorization", "Bearer secret-token")
	badTblReq.Header.Set("Content-Type", "application/json")
	badTblResp, err := http.DefaultClient.Do(badTblReq)
	if err != nil {
		t.Fatalf("post bad table render_ui: %v", err)
	}
	_ = badTblResp.Body.Close()
	if badTblResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("bad table status=%d, want 400", badTblResp.StatusCode)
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

func TestHandler_RenderUINewKinds(t *testing.T) {
	r := newFakeRenderer()
	inputs := toolapi.NewInputs(nil)
	h, err := toolapi.NewHandler("secret-token", r, inputs)
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()

	tests := []struct {
		name       string
		body       string
		wantStatus int
	}{
		{
			name:       "valid kpi",
			body:       `{"surface_id":"kpi1","kind":"kpi","payload":{"items":[{"label":"Users","value":"42","url":"https://example.com"}]}}`,
			wantStatus: http.StatusOK,
		},
		{
			name:       "invalid kpi",
			body:       `{"surface_id":"kpi2","kind":"kpi","payload":{}}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "valid kanban",
			body:       `{"surface_id":"kb1","kind":"kanban","payload":{"columns":[{"id":"todo","title":"To Do"}]}}`,
			wantStatus: http.StatusOK,
		},
		{
			name:       "invalid kanban",
			body:       `{"surface_id":"kb2","kind":"kanban","payload":{"columns":{}}}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "valid diff before/after",
			body:       `{"surface_id":"diff1","kind":"diff","payload":{"before":"a","after":"b"}}`,
			wantStatus: http.StatusOK,
		},
		{
			name:       "valid diff json",
			body:       `{"surface_id":"diff2","kind":"diff","payload":{"json":{"a":1}}}`,
			wantStatus: http.StatusOK,
		},
		{
			name:       "invalid diff",
			body:       `{"surface_id":"diff3","kind":"diff","payload":{"before":"a"}}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "valid markdown",
			body:       `{"surface_id":"md1","kind":"markdown","payload":{"content":"# Title"}}`,
			wantStatus: http.StatusOK,
		},
		{
			name:       "invalid markdown",
			body:       `{"surface_id":"md2","kind":"markdown","payload":{"content":123}}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "valid timeline",
			body:       `{"surface_id":"tl1","kind":"timeline","payload":{"items":[{"title":"Step 1"}]}}`,
			wantStatus: http.StatusOK,
		},
		{
			name:       "invalid timeline",
			body:       `{"surface_id":"tl2","kind":"timeline","payload":{}}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "valid mermaid",
			body:       `{"surface_id":"mmd1","kind":"mermaid","payload":{"code":"graph TD; A-->B;","url":"https://example.com"}}`,
			wantStatus: http.StatusOK,
		},
		{
			name:       "invalid mermaid",
			body:       `{"surface_id":"mmd2","kind":"mermaid","payload":{"code":""}}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "valid logs",
			body:       `{"surface_id":"log1","kind":"logs","payload":{"entries":[{"level":"info","message":"ok","url":"https://example.com"}]}}`,
			wantStatus: http.StatusOK,
		},
		{
			name:       "invalid logs",
			body:       `{"surface_id":"log2","kind":"logs","payload":{}}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "valid checklist",
			body:       `{"surface_id":"chk1","kind":"checklist","payload":{"items":[{"id":"1","text":"Do","done":false,"url":"https://example.com"}]}}`,
			wantStatus: http.StatusOK,
		},
		{
			name:       "invalid checklist",
			body:       `{"surface_id":"chk2","kind":"checklist","payload":{"items":{}}}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "valid calendar",
			body:       `{"surface_id":"cal1","kind":"calendar","payload":{"events":[{"title":"Sync","start":"2026-12-07T09:00:00Z","url":"https://example.com"}]}}`,
			wantStatus: http.StatusOK,
		},
		{
			name:       "invalid calendar",
			body:       `{"surface_id":"cal2","kind":"calendar","payload":{}}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "reject custom-mod",
			body:       `{"surface_id":"cm1","kind":"custom-mod","payload":{}}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "reject unknown kind",
			body:       `{"surface_id":"unk1","kind":"html","payload":{}}`,
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, srv.URL+"/api/render_ui", strings.NewReader(tt.body))
			req.Header.Set("Authorization", "Bearer secret-token")
			req.Header.Set("Content-Type", "application/json")
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatalf("post render_ui: %v", err)
			}
			_ = resp.Body.Close()
			if resp.StatusCode != tt.wantStatus {
				t.Fatalf("status = %d, want %d", resp.StatusCode, tt.wantStatus)
			}
		})
	}
}
