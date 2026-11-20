package canvas_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/doodlincorp/metamong/internal/canvas"
	"github.com/doodlincorp/metamong/internal/surface"
)

type apiSession struct {
	store *surface.Store
	done  chan struct{}
}

func (s apiSession) RunningStore(string) (*surface.Store, <-chan struct{}, error) {
	return s.store, s.done, nil
}

func TestAPIOnlyRunsRegisteredCurrentSurfaceActions(t *testing.T) {
	var count atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count.Add(1)
		if r.Method != http.MethodGet || r.URL.Query().Get("orderId") != "A&B" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL)
		}
		_, _ = w.Write([]byte(`{"status":"shipped"}`))
	}))
	t.Cleanup(server.Close)
	_, api, card := orderAPI(t, server.URL)
	call := canvas.APICall{SessionID: "s1", SurfaceID: card.ID, Revision: card.Revision - 1, Operation: "orders.getDetail", Arguments: map[string]any{"orderId": "A&B"}}
	if _, err := api.Run(context.Background(), call); err == nil {
		t.Fatal("stale surface was accepted")
	}
	call.Revision = card.Revision
	call.Operation = "unregistered"
	if _, err := api.Run(context.Background(), call); err == nil {
		t.Fatal("unregistered operation was accepted")
	}
	if got := count.Load(); got != 0 {
		t.Fatalf("rejected calls reached API: %d", got)
	}
	call.Operation = "orders.getDetail"
	result, err := api.Run(context.Background(), call)
	if err != nil || string(result) != `{"status":"shipped"}` {
		t.Fatalf("Run() = %s, %v", result, err)
	}
}

func TestAPIRedrawCancelsTheInFlightRequest(t *testing.T) {
	started := make(chan struct{})
	cancelled := make(chan struct{})
	var firstStart, firstCancel sync.Once
	server := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		firstStart.Do(func() { close(started) })
		<-r.Context().Done()
		firstCancel.Do(func() { close(cancelled) })
	}))
	t.Cleanup(server.Close)
	s, api, card := orderAPI(t, server.URL)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	call := canvas.APICall{SessionID: "s1", SurfaceID: card.ID, Revision: card.Revision, Operation: "orders.getDetail", Arguments: map[string]any{"orderId": "A"}}
	result := make(chan error, 1)
	go func() {
		_, err := api.Run(ctx, call)
		result <- err
	}()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("API did not receive request")
	}
	if _, err := api.Run(ctx, call); err == nil {
		t.Fatal("parallel request was accepted")
	}
	if _, _, err := s.store.Upsert(card); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-result:
		if err == nil {
			t.Fatal("redrawn card received the old result")
		}
	case <-ctx.Done():
		t.Fatal("redraw did not end API call")
	}
	select {
	case <-cancelled:
	case <-ctx.Done():
		t.Fatal("redraw did not cancel HTTP request")
	}
}

func TestAPIRegisterAndCheckWithoutRestart(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("orderId") != "A" {
			http.Error(w, "invalid", http.StatusBadRequest)
			return
		}
		_, _ = w.Write([]byte(`{"status":"shipped"}`))
	}))
	defer server.Close()
	path := filepath.Join(t.TempDir(), "canvas-api.json")
	api, err := canvas.LoadAPI(nil, path)
	if err != nil {
		t.Fatal(err)
	}
	if err := api.Register("orders", server.URL, []string{"orderId"}, `{"type":"object","required":["status"]}`); err != nil {
		t.Fatal(err)
	}
	args := map[string]any{"orderId": "A"}
	if err := api.Check(t.Context(), "orders", args); err != nil {
		t.Fatal(err)
	}
	reloaded, err := canvas.LoadAPI(nil, path)
	if err != nil {
		t.Fatal(err)
	}
	if err := reloaded.Check(t.Context(), "orders", args); err != nil {
		t.Fatal(err)
	}
	if err := api.Register("wrongType", server.URL, []string{"orderId"}, `{"type":"array"}`); err != nil {
		t.Fatal(err)
	}
	if err := api.Check(t.Context(), "wrongType", args); err == nil {
		t.Fatal("accepted a response that did not match the registered schema")
	}
}

func orderAPI(t *testing.T, endpoint string) (apiSession, *canvas.API, surface.Surface) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "canvas-api.json")
	config, err := json.Marshal(map[string]any{"orders.getDetail": map[string]any{
		"url": endpoint, "query": []string{"orderId"},
		"result": map[string]any{"type": "object", "properties": map[string]any{"status": map[string]any{"type": "string"}}, "required": []string{"status"}, "additionalProperties": false},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, config, 0o600); err != nil {
		t.Fatal(err)
	}
	s := apiSession{store: surface.NewStore(), done: make(chan struct{})}
	api, err := canvas.LoadAPI(s, path)
	if err != nil {
		t.Fatal(err)
	}
	card, _, err := s.store.Upsert(surface.Surface{ID: "orders", Kind: surface.KindA2UI, Payload: []byte(`[
		{"version":"1.0","createSurface":{"surfaceId":"orders","components":[
			{"id":"root","component":"Button","action":{"event":{"name":"metamong_api","context":{"operation":"orders.getDetail"}}}}
		]}}
	]`)})
	if err != nil {
		t.Fatal(err)
	}
	return s, api, card
}
