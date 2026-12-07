package surface_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"

	"github.com/tae2089/metamong/internal/surface"
)

func vegaLite(t *testing.T, title string) surface.Surface {
	t.Helper()
	return surface.Surface{
		ID:      "chart",
		Kind:    surface.KindVegaLite,
		Title:   title,
		Payload: json.RawMessage(`{"mark":"bar"}`),
	}
}

func TestStore_DeletePageRequiresCurrentRevisionsAndNoWaitingForm(t *testing.T) {
	store := surface.NewStore()
	chart := vegaLite(t, "Orders")
	chart.Page = "Orders"
	chart = mustUpsert(t, store, chart)
	references := []surface.Reference{{ID: chart.ID, Revision: chart.Revision}}
	chart = mustUpsert(t, store, chart)
	if err := store.DeletePage("Orders", references); !errors.Is(err, surface.ErrCanvasChanged) {
		t.Fatalf("stale delete error = %v", err)
	}
	waiting := form()
	waiting.Page = "Orders"
	waiting = mustUpsert(t, store, waiting)
	references = []surface.Reference{{ID: chart.ID, Revision: chart.Revision}, {ID: waiting.ID, Revision: waiting.Revision}}
	if err := store.DeletePage("Orders", references); !errors.Is(err, surface.ErrWaitingForm) {
		t.Fatalf("waiting form delete error = %v", err)
	}
	if !store.CloseInput(waiting.ID, waiting.Revision, surface.InputCancelled) {
		t.Fatal("could not close waiting form")
	}
	if err := store.DeletePage("Orders", references); err != nil {
		t.Fatal(err)
	}
	if len(store.List()) != 0 {
		t.Fatal("removed page still has cards")
	}
}

func TestStore_Upsert_NewIDIsCreated(t *testing.T) {
	store := surface.NewStore()

	_, status, err := store.Upsert(vegaLite(t, "first"))
	if err != nil {
		t.Fatalf("Upsert() error = %v", err)
	}
	if status != surface.StatusCreated {
		t.Errorf("Upsert() status = %q, want %q", status, surface.StatusCreated)
	}
}

func TestStore_Upsert_WhiteboardSucceeds(t *testing.T) {
	store := surface.NewStore()
	s := surface.Surface{
		ID:      "wb1",
		Kind:    surface.KindWhiteboard,
		Title:   "Architecture",
		Payload: json.RawMessage(`{"elements":[{"id":"n1","type":"rect","x":20,"y":20,"w":120,"h":60,"label":"API"}]}`),
	}

	stored, status, err := store.Upsert(s)
	if err != nil {
		t.Fatalf("Upsert() error = %v", err)
	}
	if status != surface.StatusCreated {
		t.Errorf("Upsert() status = %q, want %q", status, surface.StatusCreated)
	}
	if stored.Kind != surface.KindWhiteboard {
		t.Errorf("stored.Kind = %q, want %q", stored.Kind, surface.KindWhiteboard)
	}
}

func TestStore_Upsert_TableSucceeds(t *testing.T) {
	tests := []struct {
		name    string
		payload string
	}{
		{
			name:    "columns and rows",
			payload: `{"columns":[{"key":"name","label":"Name"}],"rows":[{"name":"Alice"}]}`,
		},
		{
			name:    "rows without columns",
			payload: `{"rows":[{"name":"Bob"}]}`,
		},
		{
			name:    "row containing url field",
			payload: `{"columns":[{"key":"url","label":"URL"}],"rows":[{"url":"https://example.com/api"}]}`,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := surface.NewStore()
			s := surface.Surface{
				ID:      "tbl1",
				Kind:    surface.KindTable,
				Title:   "Endpoints",
				Payload: json.RawMessage(tt.payload),
			}

			stored, status, err := store.Upsert(s)
			if err != nil {
				t.Fatalf("Upsert() error = %v", err)
			}
			if status != surface.StatusCreated {
				t.Errorf("Upsert() status = %q, want %q", status, surface.StatusCreated)
			}
			if stored.Kind != surface.KindTable {
				t.Errorf("stored.Kind = %q, want %q", stored.Kind, surface.KindTable)
			}
		})
	}
}

func TestStore_UndoDeleteDoesNotOverwriteRedrawnCard(t *testing.T) {
	store := surface.NewStore()
	card := mustUpsert(t, store, vegaLite(t, "old order"))
	if err := store.DeleteCard(surface.Reference{ID: card.ID, Revision: card.Revision}); err != nil {
		t.Fatal(err)
	}
	redrawn := mustUpsert(t, store, vegaLite(t, "new order"))
	if _, err := store.UndoDelete(); !errors.Is(err, surface.ErrCanvasChanged) {
		t.Fatalf("undo error = %v, want ErrCanvasChanged", err)
	}
	list := store.List()
	if len(list) != 1 || list[0].Title != redrawn.Title || list[0].Revision != redrawn.Revision {
		t.Fatal("undo changed the redrawn card")
	}
}

func TestStore_Upsert_InheritsCardPlacementAndClearsItForPanel(t *testing.T) {
	store := surface.NewStore()
	card := vegaLite(t, "Orders")
	card.Page = "Orders"
	card.Layout = &surface.Layout{W: 6, H: 8}
	first, _, err := store.Upsert(card)
	if err != nil || first.Display != surface.DisplayCard {
		t.Fatalf("create card = %+v, %v", first, err)
	}
	update := vegaLite(t, "Updated")
	stored, _, err := store.Upsert(update)
	if err != nil || stored.Page != card.Page || stored.Layout == nil || *stored.Layout != *card.Layout {
		t.Fatalf("update card = %+v, %v", stored, err)
	}
	panel := update
	panel.Display = surface.DisplayPanel
	stored, _, err = store.Upsert(panel)
	if err != nil || stored.Display != surface.DisplayPanel || stored.Page != "" || stored.Layout != nil {
		t.Fatalf("turn card into panel = %+v, %v", stored, err)
	}
}

func TestStore_RestoredPanelRejectsPlacementAndCanBecomeForm(t *testing.T) {
	panel := vegaLite(t, "Details")
	panel.Display = surface.DisplayPanel
	panel.Revision = 1
	restored, err := surface.RestoreStore([]surface.Surface{panel})
	if err != nil {
		t.Fatalf("RestoreStore() error = %v", err)
	}
	update := vegaLite(t, "Updated")
	update.Page = "Reports"
	if _, _, err := restored.Upsert(update); !errors.Is(err, surface.ErrInvalidSurface) {
		t.Fatalf("add page to panel without changing display: %v", err)
	}
	if got := restored.List()[0]; got.Revision != panel.Revision || got.Display != surface.DisplayPanel {
		t.Fatalf("rejected update changed panel: %+v", got)
	}
	update.Kind = surface.KindA2UI
	update.Payload = json.RawMessage(`[]`)
	update.Input = surface.InputWaiting
	form, _, err := restored.Upsert(update)
	if err != nil || form.Display != surface.DisplayCard || form.Page != "Reports" {
		t.Fatalf("turn panel into form = %+v, %v", form, err)
	}
}

func TestStore_Upsert_SameIDUpdatesInPlace(t *testing.T) {
	store := surface.NewStore()
	mustUpsert(t, store, surface.Surface{ID: "a", Kind: surface.KindA2UI, Payload: json.RawMessage(`[]`)})
	mustUpsert(t, store, vegaLite(t, "before"))
	mustUpsert(t, store, surface.Surface{ID: "b", Kind: surface.KindA2UI, Payload: json.RawMessage(`[]`)})

	_, status, err := store.Upsert(vegaLite(t, "after"))
	if err != nil {
		t.Fatalf("Upsert() error = %v", err)
	}
	if status != surface.StatusUpdated {
		t.Errorf("Upsert() status = %q, want %q", status, surface.StatusUpdated)
	}

	got := store.List()
	if ids := idsOf(got); fmt.Sprint(ids) != "[a chart b]" {
		t.Errorf("List() order = %v, want [a chart b]", ids)
	}
	if got[1].Title != "after" {
		t.Errorf("List()[1].Title = %q, want %q", got[1].Title, "after")
	}
}

func TestStore_Upsert_RejectsInvalidSurface(t *testing.T) {
	tests := []struct {
		name string
		in   surface.Surface
	}{
		{"empty id", surface.Surface{Kind: surface.KindA2UI, Payload: json.RawMessage(`[]`)}},
		{"unknown kind", surface.Surface{ID: "x", Kind: "html", Payload: json.RawMessage(`{}`)}},
		{"empty payload", surface.Surface{ID: "x", Kind: surface.KindA2UI}},
		{"payload is not JSON", surface.Surface{ID: "x", Kind: surface.KindA2UI, Payload: json.RawMessage(`{`)}},
		{"vega-lite payload is an array", surface.Surface{ID: "x", Kind: surface.KindVegaLite, Payload: json.RawMessage(`[{"mark":"bar"}]`)}},
		{"vega-lite payload is a string", surface.Surface{ID: "x", Kind: surface.KindVegaLite, Payload: json.RawMessage(`"bar"`)}},
		{"vega-lite payload is null", surface.Surface{ID: "x", Kind: surface.KindVegaLite, Payload: json.RawMessage(`null`)}},
		{"vega-lite data url", surface.Surface{ID: "x", Kind: surface.KindVegaLite, Payload: json.RawMessage(`{"data":{"url":"https://example.com/d.csv"},"mark":"bar"}`)}},
		{"vega-lite url in a layer", surface.Surface{ID: "x", Kind: surface.KindVegaLite, Payload: json.RawMessage(`{"layer":[{"data":{"url":"d.json"},"mark":"bar"}]}`)}},
		{"vega-lite url in inline values", surface.Surface{ID: "x", Kind: surface.KindVegaLite, Payload: json.RawMessage(`{"data":{"values":[{"url":"/home"}]},"mark":"bar"}`)}},
		{"whiteboard payload is an array", surface.Surface{ID: "x", Kind: surface.KindWhiteboard, Payload: json.RawMessage(`[]`)}},
		{"whiteboard payload is a string", surface.Surface{ID: "x", Kind: surface.KindWhiteboard, Payload: json.RawMessage(`"str"`)}},
		{"whiteboard elements is not an array", surface.Surface{ID: "x", Kind: surface.KindWhiteboard, Payload: json.RawMessage(`{"elements":{}}`)}},
		{"whiteboard url key", surface.Surface{ID: "x", Kind: surface.KindWhiteboard, Payload: json.RawMessage(`{"elements":[{"id":"n1","type":"rect","url":"https://evil.example/x.png"}]}`)}},
		{"table payload is an array", surface.Surface{ID: "x", Kind: surface.KindTable, Payload: json.RawMessage(`[]`)}},
		{"table missing rows", surface.Surface{ID: "x", Kind: surface.KindTable, Payload: json.RawMessage(`{"columns":[]}`)}},
		{"table rows is not an array", surface.Surface{ID: "x", Kind: surface.KindTable, Payload: json.RawMessage(`{"rows":{}}`)}},
		{"table columns is not an array", surface.Surface{ID: "x", Kind: surface.KindTable, Payload: json.RawMessage(`{"columns":{},"rows":[]}`)}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := surface.NewStore()

			_, _, err := store.Upsert(tt.in)
			if !errors.Is(err, surface.ErrInvalidSurface) {
				t.Errorf("Upsert() error = %v, want ErrInvalidSurface", err)
			}
			if n := len(store.List()); n != 0 {
				t.Errorf("List() len = %d, want 0 after rejected upsert", n)
			}
		})
	}
}

func TestStore_List_ReturnsCopy(t *testing.T) {
	store := surface.NewStore()
	mustUpsert(t, store, vegaLite(t, "original"))

	got := store.List()
	got[0].Title = "mutated"

	if title := store.List()[0].Title; title != "original" {
		t.Errorf("stored Title = %q, want %q", title, "original")
	}
}

func TestStore_Upsert_RevisionIncreasesOnEveryWrite(t *testing.T) {
	store := surface.NewStore()

	first := mustUpsert(t, store, vegaLite(t, "v1"))
	other := mustUpsert(t, store, surface.Surface{ID: "b", Kind: surface.KindA2UI, Payload: json.RawMessage(`[]`)})
	second := mustUpsert(t, store, vegaLite(t, "v2"))

	if first.Revision >= other.Revision || other.Revision >= second.Revision {
		t.Errorf("revisions = %d, %d, %d, want strictly increasing", first.Revision, other.Revision, second.Revision)
	}
	if got := store.List()[0].Revision; got != second.Revision {
		t.Errorf("List()[0].Revision = %d, want %d", got, second.Revision)
	}
}

func TestStore_Upsert_IgnoresCallerRevision(t *testing.T) {
	store := surface.NewStore()
	s := vegaLite(t, "v1")
	s.Revision = 1000

	stored := mustUpsert(t, store, s)

	if stored.Revision == 1000 {
		t.Errorf("Revision = %d, want store-assigned value", stored.Revision)
	}
}

func TestStore_Upsert_KeepsOwnCopyOfPayload(t *testing.T) {
	store := surface.NewStore()
	s := vegaLite(t, "v1")
	s.Payload = json.RawMessage(`{"n":1}`)

	returned := mustUpsert(t, store, s)
	s.Payload[5] = '9'
	returned.Payload[5] = '8'

	if got := string(store.List()[0].Payload); got != `{"n":1}` {
		t.Errorf("stored Payload = %s, want {\"n\":1}", got)
	}
}

func TestStore_List_PayloadIsCopy(t *testing.T) {
	store := surface.NewStore()
	s := vegaLite(t, "v1")
	s.Payload = json.RawMessage(`{"n":1}`)
	mustUpsert(t, store, s)

	store.List()[0].Payload[5] = '9'

	if got := string(store.List()[0].Payload); got != `{"n":1}` {
		t.Errorf("stored Payload = %s, want {\"n\":1}", got)
	}
}

func TestStore_ConcurrentUpsert(t *testing.T) {
	store := surface.NewStore()
	var wg sync.WaitGroup
	for i := range 50 {
		wg.Go(func() {
			s := surface.Surface{ID: fmt.Sprintf("s%d", i%10), Kind: surface.KindA2UI, Payload: json.RawMessage(`[]`)}
			if _, _, err := store.Upsert(s); err != nil {
				t.Errorf("Upsert() error = %v", err)
			}
		})
	}
	wg.Wait()

	if n := len(store.List()); n != 10 {
		t.Errorf("List() len = %d, want 10", n)
	}
}

func mustUpsert(t *testing.T, store *surface.Store, s surface.Surface) surface.Surface {
	t.Helper()
	stored, _, err := store.Upsert(s)
	if err != nil {
		t.Fatalf("Upsert(%q) error = %v", s.ID, err)
	}
	return stored
}

func idsOf(list []surface.Surface) []string {
	ids := make([]string, len(list))
	for i, s := range list {
		ids[i] = s.ID
	}
	return ids
}

func TestSurface_Validate_NamesWhereTheURLIs(t *testing.T) {
	s := surface.Surface{
		ID:      "x",
		Kind:    surface.KindVegaLite,
		Payload: json.RawMessage(`{"layer":[{"mark":"bar"},{"data":{"url":"d.json"}}]}`),
	}

	err := s.Validate()
	if !errors.Is(err, surface.ErrInvalidSurface) {
		t.Fatalf("Validate() error = %v, want ErrInvalidSurface", err)
	}
	if want := "layer[1].data.url"; !strings.Contains(err.Error(), want) {
		t.Errorf("Validate() error = %q, want it to name %q", err, want)
	}
}

func TestSurface_Validate_AcceptsInlineVegaLite(t *testing.T) {
	s := surface.Surface{
		ID:      "x",
		Kind:    surface.KindVegaLite,
		Payload: json.RawMessage(`{"data":{"values":[{"a":"x","b":1}]},"mark":"bar","encoding":{"x":{"field":"a"}}}`),
	}

	if err := s.Validate(); err != nil {
		t.Errorf("Validate() error = %v, want nil", err)
	}
}

func TestSurface_Validate_NamesTheSameURLEveryTime(t *testing.T) {
	s := surface.Surface{
		ID:      "x",
		Kind:    surface.KindVegaLite,
		Payload: json.RawMessage(`{"transform":[{"lookup":"a","from":{"data":{"url":"b.json"}}}],"data":{"url":"a.json"},"mark":"bar"}`),
	}

	first := s.Validate()
	if first == nil || !strings.Contains(first.Error(), `"data.url"`) {
		t.Fatalf("Validate() error = %v, want it to name \"data.url\"", first)
	}
	for range 20 {
		if err := s.Validate(); err.Error() != first.Error() {
			t.Fatalf("Validate() error = %q, earlier %q", err, first)
		}
	}
}

func form() surface.Surface {
	return surface.Surface{ID: "deploy", Kind: surface.KindA2UI, Payload: json.RawMessage(`[]`), Input: surface.InputWaiting}
}

func TestStore_CloseInput_EndsFormAtSameRevision(t *testing.T) {
	store := surface.NewStore()
	stored := mustUpsert(t, store, form())

	if !store.CloseInput("deploy", stored.Revision, surface.InputSubmitted) {
		t.Fatal("CloseInput() = false, want true for the waiting form")
	}

	got := store.List()[0]
	if got.Input != surface.InputSubmitted || got.Revision != stored.Revision {
		t.Errorf("stored = {Input:%q Revision:%d}, want {submitted %d}", got.Input, got.Revision, stored.Revision)
	}
}

func TestStore_CloseInput_LeavesOtherSurfacesAlone(t *testing.T) {
	tests := []struct {
		name  string
		setup func(store *surface.Store) uint64 // returns the revision to close
	}{
		{"unknown id", func(*surface.Store) uint64 { return 1 }},
		{"replaced form", func(store *surface.Store) uint64 {
			old := mustUpsert(t, store, form())
			mustUpsert(t, store, form())
			return old.Revision
		}},
		{"render_ui card", func(store *surface.Store) uint64 {
			s := form()
			s.Input = ""
			return mustUpsert(t, store, s).Revision
		}},
		{"already ended", func(store *surface.Store) uint64 {
			rev := mustUpsert(t, store, form()).Revision
			store.CloseInput("deploy", rev, surface.InputTimeout)
			return rev
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := surface.NewStore()
			rev := tt.setup(store)
			before := store.List()

			if store.CloseInput("deploy", rev, surface.InputCancelled) {
				t.Error("CloseInput() = true, want false")
			}
			if after := store.List(); fmt.Sprint(after) != fmt.Sprint(before) {
				t.Errorf("List() changed: before %+v, after %+v", before, after)
			}
		})
	}
}

func TestStore_CloseInput_RejectsNonEndState(t *testing.T) {
	for _, state := range []surface.InputState{surface.InputWaiting, "bogus", ""} {
		store := surface.NewStore()
		rev := mustUpsert(t, store, form()).Revision

		if store.CloseInput("deploy", rev, state) {
			t.Errorf("CloseInput(%q) = true, want false", state)
		}
		if got := store.List()[0].Input; got != surface.InputWaiting {
			t.Errorf("CloseInput(%q) left input %q, want waiting", state, got)
		}
	}
}

func TestStore_Upsert_RejectsEndedInput(t *testing.T) {
	store := surface.NewStore()
	for _, in := range []surface.InputState{surface.InputSubmitted, "bogus"} {
		s := form()
		s.Input = in
		if _, _, err := store.Upsert(s); !errors.Is(err, surface.ErrInvalidSurface) {
			t.Errorf("Upsert(input %q) error = %v, want ErrInvalidSurface", in, err)
		}
	}
}

func TestSurface_JSON_InputOnlyForForms(t *testing.T) {
	plain, _ := json.Marshal(vegaLite(t, "x"))
	if strings.Contains(string(plain), `"input"`) {
		t.Errorf("render_ui surface JSON = %s, want no input", plain)
	}
	f, _ := json.Marshal(form())
	if !strings.Contains(string(f), `"input":"waiting"`) {
		t.Errorf("form surface JSON = %s, want input waiting", f)
	}
}

func TestRestoreStore_KeepsOrderRevisionsAndEndedInputs(t *testing.T) {
	saved := []surface.Surface{
		{ID: "b", Kind: surface.KindVegaLite, Payload: json.RawMessage(`{"mark":"bar"}`), Revision: 5},
		{ID: "a", Kind: surface.KindA2UI, Payload: json.RawMessage(`[]`), Revision: 2, Input: surface.InputSubmitted},
	}

	store, err := surface.RestoreStore(saved)
	if err != nil {
		t.Fatalf("RestoreStore() error = %v", err)
	}

	got := store.List()
	if len(got) != 2 || got[0].ID != "b" || got[1].ID != "a" {
		t.Fatalf("List() = %+v, want order b, a", got)
	}
	if got[0].Revision != 5 || got[1].Revision != 2 || got[1].Input != surface.InputSubmitted {
		t.Fatalf("List() = %+v, want saved revisions and input", got)
	}
	next, _, err := store.Upsert(vegaLite(t, "next"))
	if err != nil {
		t.Fatalf("Upsert() error = %v", err)
	}
	if next.Revision != 6 {
		t.Fatalf("Upsert() revision = %d, want 6 after the highest saved revision", next.Revision)
	}
}

func TestRestoreStore_WaitingFormComesBackCancelled(t *testing.T) {
	saved := []surface.Surface{
		{ID: "form", Kind: surface.KindA2UI, Payload: json.RawMessage(`[]`), Revision: 1, Input: surface.InputWaiting},
	}

	store, err := surface.RestoreStore(saved)
	if err != nil {
		t.Fatalf("RestoreStore() error = %v", err)
	}

	if got := store.List()[0].Input; got != surface.InputCancelled {
		t.Fatalf("Input = %q, want %q", got, surface.InputCancelled)
	}
	if store.CloseInput("form", 1, surface.InputSubmitted) {
		t.Fatal("CloseInput() = true for a restored form, want false")
	}
}

func TestRestoreStore_RejectsBadSurfaces(t *testing.T) {
	ok := surface.Surface{ID: "a", Kind: surface.KindA2UI, Payload: json.RawMessage(`[]`), Revision: 1}
	tests := map[string][]surface.Surface{
		"invalid payload": {{ID: "a", Kind: surface.KindA2UI, Payload: json.RawMessage(`{`), Revision: 1}},
		"chart with url":  {{ID: "a", Kind: surface.KindVegaLite, Payload: json.RawMessage(`{"data":{"url":"x"}}`), Revision: 1}},
		"duplicate id":    {ok, {ID: "a", Kind: surface.KindA2UI, Payload: json.RawMessage(`[]`), Revision: 2}},
		"zero revision":   {{ID: "a", Kind: surface.KindA2UI, Payload: json.RawMessage(`[]`)}},
		"unknown input":   {{ID: "a", Kind: surface.KindA2UI, Payload: json.RawMessage(`[]`), Revision: 1, Input: "done"}},
	}
	for name, saved := range tests {
		t.Run(name, func(t *testing.T) {
			_, err := surface.RestoreStore(saved)
			if !errors.Is(err, surface.ErrInvalidSurface) {
				t.Fatalf("RestoreStore() error = %v, want ErrInvalidSurface", err)
			}
		})
	}
}

func withLayout(l surface.Layout) surface.Surface {
	s := surface.Surface{ID: "chart", Kind: surface.KindVegaLite, Payload: json.RawMessage(`{"mark":"bar"}`)}
	s.Layout = &l
	return s
}

func TestSurface_Validate_RejectsLayoutOutOfRange(t *testing.T) {
	tests := []struct {
		name   string
		layout surface.Layout
		cause  string
	}{
		{"negative x", surface.Layout{X: -1, Y: 0, W: 2, H: 2}, "layout.x"},
		{"x past the last column", surface.Layout{X: 12, Y: 0, W: 2, H: 2}, "layout.x"},
		{"negative y", surface.Layout{X: 0, Y: -1, W: 2, H: 2}, "layout.y"},
		{"y too far down", surface.Layout{X: 0, Y: 1001, W: 2, H: 2}, "layout.y"},
		{"too narrow", surface.Layout{X: 0, Y: 0, W: 1, H: 2}, "layout.w"},
		{"too wide", surface.Layout{X: 0, Y: 0, W: 13, H: 2}, "layout.w"},
		{"too short", surface.Layout{X: 0, Y: 0, W: 2, H: 1}, "layout.h"},
		{"too tall", surface.Layout{X: 0, Y: 0, W: 2, H: 41}, "layout.h"},
		{"past the right edge", surface.Layout{X: 11, Y: 0, W: 2, H: 2}, "layout.x + layout.w"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := withLayout(tt.layout).Validate()
			if !errors.Is(err, surface.ErrInvalidSurface) {
				t.Fatalf("Validate() error = %v, want ErrInvalidSurface", err)
			}
			if !strings.Contains(err.Error(), tt.cause) {
				t.Errorf("Validate() error = %q, want it to name %q", err, tt.cause)
			}
		})
	}
}

func TestSurface_Validate_AcceptsLayoutAtTheEdges(t *testing.T) {
	for _, l := range []surface.Layout{
		{X: 0, Y: 0, W: 2, H: 2},
		{X: 0, Y: 1000, W: 12, H: 40},
		{X: 10, Y: 3, W: 2, H: 8},
	} {
		if err := withLayout(l).Validate(); err != nil {
			t.Errorf("Validate(%+v) error = %v, want nil", l, err)
		}
	}
}

func TestStore_Upsert_KeepsLayoutWhenDrawnAgainWithoutOne(t *testing.T) {
	store := surface.NewStore()
	mustUpsert(t, store, withLayout(surface.Layout{X: 6, Y: 0, W: 6, H: 8}))

	stored := mustUpsert(t, store, vegaLite(t, "again"))

	want := surface.Layout{X: 6, Y: 0, W: 6, H: 8}
	if stored.Layout == nil || *stored.Layout != want {
		t.Fatalf("Upsert() layout = %v, want %+v", stored.Layout, want)
	}
	if got := store.List()[0].Layout; got == nil || *got != want {
		t.Fatalf("List() layout = %v, want %+v", got, want)
	}
}

func TestStore_Upsert_NewLayoutReplacesOld(t *testing.T) {
	store := surface.NewStore()
	mustUpsert(t, store, withLayout(surface.Layout{X: 6, Y: 0, W: 6, H: 8}))

	stored := mustUpsert(t, store, withLayout(surface.Layout{X: 0, Y: 2, W: 4, H: 4}))

	if want := (surface.Layout{X: 0, Y: 2, W: 4, H: 4}); stored.Layout == nil || *stored.Layout != want {
		t.Fatalf("Upsert() layout = %v, want %+v", stored.Layout, want)
	}
}

func TestSurface_JSON_LayoutOnlyWhenSet(t *testing.T) {
	plain, _ := json.Marshal(vegaLite(t, "x"))
	if strings.Contains(string(plain), `"layout"`) {
		t.Errorf("surface JSON = %s, want no layout", plain)
	}
	placed, _ := json.Marshal(withLayout(surface.Layout{X: 1, Y: 2, W: 3, H: 4}))
	if !strings.Contains(string(placed), `"layout":{"x":1,"y":2,"w":3,"h":4}`) {
		t.Errorf("surface JSON = %s, want layout {x:1 y:2 w:3 h:4}", placed)
	}
}

func TestRestoreStore_RejectsBadLayout(t *testing.T) {
	s := withLayout(surface.Layout{X: 0, Y: 0, W: 0, H: 0})
	s.Revision = 1
	if _, err := surface.RestoreStore([]surface.Surface{s}); !errors.Is(err, surface.ErrInvalidSurface) {
		t.Fatalf("RestoreStore() error = %v, want ErrInvalidSurface", err)
	}
}

func TestStore_Layout_IsNotSharedWithCallers(t *testing.T) {
	store := surface.NewStore()
	in := withLayout(surface.Layout{X: 0, Y: 0, W: 6, H: 8})

	stored := mustUpsert(t, store, in)
	in.Layout.X = 3
	stored.Layout.Y = 9
	store.List()[0].Layout.W = 2

	want := surface.Layout{X: 0, Y: 0, W: 6, H: 8}
	if got := store.List()[0].Layout; got == nil || *got != want {
		t.Fatalf("List() layout = %v, want %+v after callers changed their copies", got, want)
	}
}

func TestRestoreStore_KeepsLayout(t *testing.T) {
	s := withLayout(surface.Layout{X: 6, Y: 4, W: 6, H: 8})
	s.Revision = 1

	store, err := surface.RestoreStore([]surface.Surface{s})
	if err != nil {
		t.Fatalf("RestoreStore() error = %v", err)
	}
	s.Layout.X = 0

	want := surface.Layout{X: 6, Y: 4, W: 6, H: 8}
	if got := store.List()[0].Layout; got == nil || *got != want {
		t.Fatalf("List() layout = %v, want %+v", got, want)
	}
}

func TestStore_Upsert_NewKindsSucceed(t *testing.T) {
	tests := []struct {
		name    string
		kind    surface.Kind
		payload string
	}{
		{
			name:    "kpi with items and url",
			kind:    surface.KindKPI,
			payload: `{"items":[{"label":"Revenue","value":"$10k","url":"https://example.com/kpi"}]}`,
		},
		{
			name:    "kanban with columns and url",
			kind:    surface.KindKanban,
			payload: `{"columns":[{"id":"todo","title":"To Do","cards":[{"title":"Task","url":"https://example.com/task"}]}]}`,
		},
		{
			name:    "diff with before and after strings",
			kind:    surface.KindDiff,
			payload: `{"before":"line1\nline2","after":"line1\nline3","url":"https://example.com/diff"}`,
		},
		{
			name:    "diff with json object",
			kind:    surface.KindDiff,
			payload: `{"json":{"before":{"a":1},"after":{"a":2},"url":"https://example.com/json"}}`,
		},
		{
			name:    "diff with json null",
			kind:    surface.KindDiff,
			payload: `{"json":null}`,
		},
		{
			name:    "markdown with content and url",
			kind:    surface.KindMarkdown,
			payload: `{"content":"# Hello\n[link](https://example.com)","url":"https://example.com/md"}`,
		},
		{
			name:    "timeline with items and url",
			kind:    surface.KindTimeline,
			payload: `{"items":[{"time":"2026-01-01","title":"Launch","url":"https://example.com/event"}]}`,
		},
		{
			name:    "mermaid with code and url",
			kind:    surface.KindMermaid,
			payload: `{"code":"graph TD; A-->B;","url":"https://example.com/mermaid"}`,
		},
		{
			name:    "logs with entries and url",
			kind:    surface.KindLogs,
			payload: `{"entries":[{"level":"info","message":"started","url":"https://example.com/log"}]}`,
		},
		{
			name:    "checklist with items and url",
			kind:    surface.KindChecklist,
			payload: `{"items":[{"id":"1","text":"Write tests","done":true,"url":"https://example.com/task"}]}`,
		},
		{
			name:    "calendar with events and url",
			kind:    surface.KindCalendar,
			payload: `{"events":[{"title":"Standup","start":"2026-12-07T09:00:00Z","url":"https://example.com/cal"}]}`,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := surface.NewStore()
			s := surface.Surface{
				ID:      "s1",
				Kind:    tt.kind,
				Title:   "Test",
				Payload: json.RawMessage(tt.payload),
			}

			stored, status, err := store.Upsert(s)
			if err != nil {
				t.Fatalf("Upsert() error = %v", err)
			}
			if status != surface.StatusCreated {
				t.Errorf("Upsert() status = %q, want %q", status, surface.StatusCreated)
			}
			if stored.Kind != tt.kind {
				t.Errorf("stored.Kind = %q, want %q", stored.Kind, tt.kind)
			}
		})
	}
}

func TestStore_Upsert_RejectsInvalidNewKinds(t *testing.T) {
	tests := []struct {
		name string
		in   surface.Surface
	}{
		{"kpi payload is an array", surface.Surface{ID: "x", Kind: surface.KindKPI, Payload: json.RawMessage(`[]`)}},
		{"kpi missing items", surface.Surface{ID: "x", Kind: surface.KindKPI, Payload: json.RawMessage(`{}`)}},
		{"kpi items is not an array", surface.Surface{ID: "x", Kind: surface.KindKPI, Payload: json.RawMessage(`{"items":{}}`)}},
		{"kanban payload is an array", surface.Surface{ID: "x", Kind: surface.KindKanban, Payload: json.RawMessage(`[]`)}},
		{"kanban missing columns", surface.Surface{ID: "x", Kind: surface.KindKanban, Payload: json.RawMessage(`{}`)}},
		{"kanban columns is not an array", surface.Surface{ID: "x", Kind: surface.KindKanban, Payload: json.RawMessage(`{"columns":{}}`)}},
		{"diff payload is an array", surface.Surface{ID: "x", Kind: surface.KindDiff, Payload: json.RawMessage(`[]`)}},
		{"diff empty object", surface.Surface{ID: "x", Kind: surface.KindDiff, Payload: json.RawMessage(`{}`)}},
		{"diff missing after", surface.Surface{ID: "x", Kind: surface.KindDiff, Payload: json.RawMessage(`{"before":"a"}`)}},
		{"diff missing before", surface.Surface{ID: "x", Kind: surface.KindDiff, Payload: json.RawMessage(`{"after":"b"}`)}},
		{"diff before is not a string", surface.Surface{ID: "x", Kind: surface.KindDiff, Payload: json.RawMessage(`{"before":123,"after":"b"}`)}},
		{"diff after is not a string", surface.Surface{ID: "x", Kind: surface.KindDiff, Payload: json.RawMessage(`{"before":"a","after":true}`)}},
		{"markdown payload is an array", surface.Surface{ID: "x", Kind: surface.KindMarkdown, Payload: json.RawMessage(`[]`)}},
		{"markdown missing content", surface.Surface{ID: "x", Kind: surface.KindMarkdown, Payload: json.RawMessage(`{}`)}},
		{"markdown content is not a string", surface.Surface{ID: "x", Kind: surface.KindMarkdown, Payload: json.RawMessage(`{"content":123}`)}},
		{"timeline payload is an array", surface.Surface{ID: "x", Kind: surface.KindTimeline, Payload: json.RawMessage(`[]`)}},
		{"timeline missing items", surface.Surface{ID: "x", Kind: surface.KindTimeline, Payload: json.RawMessage(`{}`)}},
		{"timeline items is not an array", surface.Surface{ID: "x", Kind: surface.KindTimeline, Payload: json.RawMessage(`{"items":"bad"}`)}},
		{"mermaid payload is an array", surface.Surface{ID: "x", Kind: surface.KindMermaid, Payload: json.RawMessage(`[]`)}},
		{"mermaid missing code", surface.Surface{ID: "x", Kind: surface.KindMermaid, Payload: json.RawMessage(`{}`)}},
		{"mermaid empty code", surface.Surface{ID: "x", Kind: surface.KindMermaid, Payload: json.RawMessage(`{"code":""}`)}},
		{"mermaid whitespace code", surface.Surface{ID: "x", Kind: surface.KindMermaid, Payload: json.RawMessage(`{"code":"   "}`)}},
		{"mermaid code is not a string", surface.Surface{ID: "x", Kind: surface.KindMermaid, Payload: json.RawMessage(`{"code":123}`)}},
		{"logs payload is an array", surface.Surface{ID: "x", Kind: surface.KindLogs, Payload: json.RawMessage(`[]`)}},
		{"logs missing entries", surface.Surface{ID: "x", Kind: surface.KindLogs, Payload: json.RawMessage(`{}`)}},
		{"logs entries is not an array", surface.Surface{ID: "x", Kind: surface.KindLogs, Payload: json.RawMessage(`{"entries":{}}`)}},
		{"checklist payload is an array", surface.Surface{ID: "x", Kind: surface.KindChecklist, Payload: json.RawMessage(`[]`)}},
		{"checklist missing items", surface.Surface{ID: "x", Kind: surface.KindChecklist, Payload: json.RawMessage(`{}`)}},
		{"checklist items is not an array", surface.Surface{ID: "x", Kind: surface.KindChecklist, Payload: json.RawMessage(`{"items":"bad"}`)}},
		{"calendar payload is an array", surface.Surface{ID: "x", Kind: surface.KindCalendar, Payload: json.RawMessage(`[]`)}},
		{"calendar missing events", surface.Surface{ID: "x", Kind: surface.KindCalendar, Payload: json.RawMessage(`{}`)}},
		{"calendar events is not an array", surface.Surface{ID: "x", Kind: surface.KindCalendar, Payload: json.RawMessage(`{"events":123}`)}},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := surface.NewStore()

			_, _, err := store.Upsert(tt.in)
			if !errors.Is(err, surface.ErrInvalidSurface) {
				t.Errorf("Upsert() error = %v, want ErrInvalidSurface", err)
			}
			if n := len(store.List()); n != 0 {
				t.Errorf("List() len = %d, want 0 after rejected upsert", n)
			}
		})
	}
}

func TestStore_UpdatePayload_EditableKindsSucceed(t *testing.T) {
	tests := []struct {
		name           string
		kind           surface.Kind
		initialPayload string
		updatedPayload string
	}{
		{
			name:           "whiteboard",
			kind:           surface.KindWhiteboard,
			initialPayload: `{"elements":[{"id":"1"}]}`,
			updatedPayload: `{"elements":[{"id":"1"},{"id":"2"}]}`,
		},
		{
			name:           "kanban",
			kind:           surface.KindKanban,
			initialPayload: `{"columns":[{"id":"todo","title":"To Do"}]}`,
			updatedPayload: `{"columns":[{"id":"done","title":"Done"}]}`,
		},
		{
			name:           "checklist",
			kind:           surface.KindChecklist,
			initialPayload: `{"items":[{"id":"1","text":"Task","done":false}]}`,
			updatedPayload: `{"items":[{"id":"1","text":"Task","done":true}]}`,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := surface.NewStore()
			initial := mustUpsert(t, store, surface.Surface{
				ID:      "s1",
				Kind:    tt.kind,
				Title:   "Editable",
				Payload: json.RawMessage(tt.initialPayload),
				Layout:  &surface.Layout{X: 0, Y: 0, W: 4, H: 4},
			})

			updated, err := store.UpdatePayload("s1", json.RawMessage(tt.updatedPayload))
			if err != nil {
				t.Fatalf("UpdatePayload() error = %v", err)
			}
			if updated.Revision != initial.Revision+1 {
				t.Errorf("UpdatePayload() Revision = %d, want %d", updated.Revision, initial.Revision+1)
			}
			if string(updated.Payload) != tt.updatedPayload {
				t.Errorf("UpdatePayload() Payload = %s, want %s", updated.Payload, tt.updatedPayload)
			}

			// Mutating returned slice/layout must not affect store.
			updated.Payload[0] = 'X'
			updated.Layout.W = 12

			listed := store.List()
			if len(listed) != 1 {
				t.Fatalf("List() len = %d, want 1", len(listed))
			}
			if string(listed[0].Payload) != tt.updatedPayload {
				t.Errorf("List()[0].Payload = %s, want %s", listed[0].Payload, tt.updatedPayload)
			}
			if listed[0].Layout.W != 4 {
				t.Errorf("List()[0].Layout.W = %d, want 4", listed[0].Layout.W)
			}
		})
	}
}

func TestStore_UpdatePayload_Errors(t *testing.T) {
	tests := []struct {
		name    string
		setup   func(t *testing.T, st *surface.Store)
		id      string
		payload json.RawMessage
		wantErr error
	}{
		{
			name:    "unknown id",
			setup:   func(_ *testing.T, _ *surface.Store) {},
			id:      "missing",
			payload: json.RawMessage(`{"items":[]}`),
			wantErr: surface.ErrCanvasChanged,
		},
		{
			name: "non-editable a2ui",
			setup: func(t *testing.T, st *surface.Store) {
				t.Helper()
				mustUpsert(t, st, surface.Surface{
					ID:      "s1",
					Kind:    surface.KindA2UI,
					Payload: json.RawMessage(`[{"beginRendering":{"surfaceId":"s1","root":"r"}}]`),
				})
			},
			id:      "s1",
			payload: json.RawMessage(`[{"deleteSurface":{"surfaceId":"s1"}}]`),
			wantErr: surface.ErrInvalidSurface,
		},
		{
			name: "non-editable vega-lite",
			setup: func(t *testing.T, st *surface.Store) {
				t.Helper()
				mustUpsert(t, st, surface.Surface{
					ID:      "s1",
					Kind:    surface.KindVegaLite,
					Payload: json.RawMessage(`{"mark":"bar"}`),
				})
			},
			id:      "s1",
			payload: json.RawMessage(`{"mark":"line"}`),
			wantErr: surface.ErrInvalidSurface,
		},
		{
			name: "non-editable custom-mod",
			setup: func(t *testing.T, st *surface.Store) {
				t.Helper()
				mustUpsert(t, st, surface.Surface{
					ID:      "s1",
					Kind:    surface.KindCustomMod,
					Payload: json.RawMessage(`{"html":"<div>hi</div>"}`),
				})
			},
			id:      "s1",
			payload: json.RawMessage(`{"html":"<div>bye</div>"}`),
			wantErr: surface.ErrInvalidSurface,
		},
		{
			name: "invalid payload for checklist",
			setup: func(t *testing.T, st *surface.Store) {
				t.Helper()
				mustUpsert(t, st, surface.Surface{
					ID:      "s1",
					Kind:    surface.KindChecklist,
					Payload: json.RawMessage(`{"items":[]}`),
				})
			},
			id:      "s1",
			payload: json.RawMessage(`{}`),
			wantErr: surface.ErrInvalidSurface,
		},
		{
			name: "invalid json for kanban",
			setup: func(t *testing.T, st *surface.Store) {
				t.Helper()
				mustUpsert(t, st, surface.Surface{
					ID:      "s1",
					Kind:    surface.KindKanban,
					Payload: json.RawMessage(`{"columns":[]}`),
				})
			},
			id:      "s1",
			payload: json.RawMessage(`{not-json`),
			wantErr: surface.ErrInvalidSurface,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := surface.NewStore()
			tt.setup(t, store)
			before := store.List()

			_, err := store.UpdatePayload(tt.id, tt.payload)
			if !errors.Is(err, tt.wantErr) {
				t.Fatalf("UpdatePayload() error = %v, want %v", err, tt.wantErr)
			}

			after := store.List()
			if len(after) != len(before) {
				t.Fatalf("List() len = %d, want %d", len(after), len(before))
			}
			if len(after) == 1 && after[0].Revision != before[0].Revision {
				t.Errorf("Revision changed on error: got %d, want %d", after[0].Revision, before[0].Revision)
			}
		})
	}
}
