package mod_test

import (
	"context"
	"encoding/json"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/tae2089/metamong/internal/mod"
	"github.com/tae2089/metamong/internal/surface"
)

func TestInjectData_VegaLiteAndA2UI(t *testing.T) {
	// Vega-Lite: replaces data.values with fetched array
	vlTemplate := json.RawMessage(`{"mark":"bar","encoding":{"x":{"field":"k"},"y":{"field":"v"}}}`)
	out, err := mod.InjectData(surface.KindVegaLite, "mod_sales", vlTemplate, "", []any{
		map[string]any{"k": "A", "v": 10},
	})
	if err != nil {
		t.Fatalf("InjectData vega-lite: %v", err)
	}
	var vl map[string]any
	if err := json.Unmarshal(out, &vl); err != nil {
		t.Fatalf("unmarshal vega-lite: %v", err)
	}
	dataObj, _ := vl["data"].(map[string]any)
	vals, _ := dataObj["values"].([]any)
	if len(vals) != 1 {
		t.Fatalf("expected 1 datum in data.values, got %+v", vl["data"])
	}

	// Vega-Lite with dataPath extracting nested array from object response
	out2, err := mod.InjectData(surface.KindVegaLite, "mod_sales", vlTemplate, "items", map[string]any{
		"items": []any{map[string]any{"k": "B", "v": 20}},
	})
	if err != nil {
		t.Fatalf("InjectData vega-lite nested: %v", err)
	}
	var vl2 map[string]any
	_ = json.Unmarshal(out2, &vl2)
	vals2 := vl2["data"].(map[string]any)["values"].([]any)
	if len(vals2) != 1 {
		t.Fatalf("expected 1 nested datum, got %+v", vl2["data"])
	}

	// A2UI: rewrites surfaceId and appends updateDataModel message
	a2uiTemplate := json.RawMessage(`[
		{"version":"1.0","createSurface":{"surfaceId":"orig","catalogId":"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"}},
		{"version":"1.0","updateComponents":{"surfaceId":"orig","components":[]}}
	]`)
	outA2UI, err := mod.InjectData(surface.KindA2UI, "mod_kpi", a2uiTemplate, "/metrics", map[string]any{"count": 42})
	if err != nil {
		t.Fatalf("InjectData a2ui: %v", err)
	}
	var msgs []map[string]any
	if err := json.Unmarshal(outA2UI, &msgs); err != nil {
		t.Fatalf("unmarshal a2ui: %v", err)
	}
	if len(msgs) != 3 {
		t.Fatalf("expected 3 a2ui messages, got %d", len(msgs))
	}
	cs := msgs[0]["createSurface"].(map[string]any)
	if cs["surfaceId"] != "mod_kpi" {
		t.Fatalf("surfaceId = %v, want mod_kpi", cs["surfaceId"])
	}
	udm := msgs[2]["updateDataModel"].(map[string]any)
	if udm["surfaceId"] != "mod_kpi" || udm["path"] != "/metrics" {
		t.Fatalf("unexpected updateDataModel: %+v", udm)
	}
}

type fakeFetcher struct {
	calls atomic.Int32
	val   any
	err   error
}

func (f *fakeFetcher) Fetch(_ context.Context, _ string, _ map[string]any) (any, error) {
	n := f.calls.Add(1)
	if f.err != nil {
		return nil, f.err
	}
	if f.val != nil {
		return f.val, nil
	}
	return []any{map[string]any{"tick": n}}, nil
}

func (f *fakeFetcher) ListOperations() []string {
	return []string{"sales.daily"}
}

type fakeTarget struct {
	mu       sync.Mutex
	rendered []surface.Surface
	store    *surface.Store
}

func newFakeTarget() *fakeTarget {
	return &fakeTarget{store: surface.NewStore()}
}

func (ft *fakeTarget) Store(_ string) (*surface.Store, error) {
	return ft.store, nil
}

func (ft *fakeTarget) RenderSurface(_ string, s surface.Surface) (surface.Surface, error) {
	stored, _, err := ft.store.Upsert(s)
	if err != nil {
		return surface.Surface{}, err
	}
	ft.mu.Lock()
	ft.rendered = append(ft.rendered, stored)
	ft.mu.Unlock()
	return stored, nil
}

func (ft *fakeTarget) count() int {
	ft.mu.Lock()
	defer ft.mu.Unlock()
	return len(ft.rendered)
}

func TestManager_PromoteApprovePollAndPersist(t *testing.T) {
	dir := t.TempDir()
	fetcher := &fakeFetcher{}
	target := newFakeTarget()

	// Seed a card on the canvas to promote.
	seed, _, err := target.store.Upsert(surface.Surface{
		ID:      "sales_card",
		Kind:    surface.KindVegaLite,
		Title:   "Daily Sales",
		Payload: json.RawMessage(`{"mark":"bar","data":{"values":[{"x":1}]}}`),
	})
	if err != nil {
		t.Fatalf("seed surface: %v", err)
	}

	mgr, err := mod.OpenManager(dir, fetcher, target, nil)
	if err != nil {
		t.Fatalf("OpenManager: %v", err)
	}
	defer mgr.Close()

	svc := mgr.Service()
	view, err := svc.PromoteFromCard("s1", seed.ID, "daily_sales", "Daily Sales Mod", "sales.daily", map[string]any{"days": "7"}, "", 1)
	if err != nil {
		t.Fatalf("PromoteFromCard: %v", err)
	}
	if view.Mod.Approved || view.Mod.Enabled {
		t.Fatalf("newly promoted mod must start unapproved and disabled: %+v", view.Mod)
	}

	// Cannot enable before approval.
	if err := svc.SetEnabled("s1", "daily_sales", true); err == nil {
		t.Fatal("expected error when enabling unapproved mod")
	}

	// Approve & enable -> polls immediately and on 1s interval.
	if err := svc.ApproveAndEnable("s1", "daily_sales"); err != nil {
		t.Fatalf("ApproveAndEnable: %v", err)
	}

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if target.count() >= 2 {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if target.count() < 2 {
		t.Fatalf("expected at least 2 polled renders within 3s, got %d", target.count())
	}

	// Disable stops polling.
	if err := svc.SetEnabled("s1", "daily_sales", false); err != nil {
		t.Fatalf("SetEnabled(false): %v", err)
	}
	mgr.Close()
	assertPersistedMod(t, dir, fetcher, target, "daily_sales")
}

func assertPersistedMod(t *testing.T, dir string, fetcher mod.Fetcher, target mod.Target, id string) {
	t.Helper()
	mgr2, err := mod.OpenManager(dir, fetcher, target, nil)
	if err != nil {
		t.Fatalf("second OpenManager: %v", err)
	}
	defer mgr2.Close()

	list := mgr2.Service().List()
	if len(list) != 1 || list[0].Mod.ID != id || !list[0].Mod.Approved || list[0].Mod.Enabled {
		t.Fatalf("unexpected persisted list: %+v", list)
	}
}
