package canvas_test

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/doodlincorp/metamong/internal/canvas"
	"github.com/doodlincorp/metamong/internal/surface"
)

// stores maps session IDs to their surface stores.
type stores map[string]*surface.Store

func (m stores) Store(sessionID string) (*surface.Store, error) {
	st, ok := m[sessionID]
	if !ok {
		return nil, errUnknown
	}
	return st, nil
}

var errUnknown = errors.New("unknown session")

type emitted struct {
	name string
	data any
}

type fakeEmitter struct{ events []emitted }

func (f *fakeEmitter) Emit(name string, data ...any) bool {
	f.events = append(f.events, emitted{name: name, data: data[0]})
	return false
}

func TestRenderer_Render_StoresAndNotifiesFrontend(t *testing.T) {
	store := surface.NewStore()
	emitter := &fakeEmitter{}
	renderer := canvas.NewRenderer("s1", store, emitter)
	s := surface.Surface{ID: "chart", Kind: surface.KindVegaLite, Payload: json.RawMessage(`{}`)}

	_, status, err := renderer.Render(s)
	if err != nil {
		t.Fatalf("Render() error = %v", err)
	}
	if status != surface.StatusCreated {
		t.Errorf("Render() status = %q, want %q", status, surface.StatusCreated)
	}
	got, err := canvas.NewService(stores{"s1": store}).Surfaces("s1")
	if err != nil || len(got) != 1 {
		t.Errorf("Surfaces(s1) = %d surfaces, %v; want 1, nil", len(got), err)
	}
	if len(emitter.events) != 1 || emitter.events[0].name != canvas.EventSurfaceChanged {
		t.Fatalf("emitted = %+v, want one %q event", emitter.events, canvas.EventSurfaceChanged)
	}
	ev := emitter.events[0].data.(canvas.SurfaceChanged)
	if ev.SessionID != "s1" || ev.Surface.ID != "chart" {
		t.Errorf("event = {SessionID:%q Surface.ID:%q}, want {s1 chart}", ev.SessionID, ev.Surface.ID)
	}
}

func TestRenderer_Render_InvalidSurfaceIsNotEmitted(t *testing.T) {
	emitter := &fakeEmitter{}
	renderer := canvas.NewRenderer("s1", surface.NewStore(), emitter)

	_, _, err := renderer.Render(surface.Surface{Kind: surface.KindA2UI})
	if !errors.Is(err, surface.ErrInvalidSurface) {
		t.Errorf("Render() error = %v, want ErrInvalidSurface", err)
	}
	if len(emitter.events) != 0 {
		t.Errorf("emitted = %+v, want none", emitter.events)
	}
}

func TestRenderer_Render_SameIDEmitsNewerRevision(t *testing.T) {
	emitter := &fakeEmitter{}
	renderer := canvas.NewRenderer("s1", surface.NewStore(), emitter)
	s := surface.Surface{ID: "chart", Kind: surface.KindVegaLite, Title: "v1", Payload: json.RawMessage(`{}`)}
	if _, _, err := renderer.Render(s); err != nil {
		t.Fatalf("Render(v1) error = %v", err)
	}
	s.Title = "v2"

	_, status, err := renderer.Render(s)
	if err != nil {
		t.Fatalf("Render(v2) error = %v", err)
	}
	if status != surface.StatusUpdated {
		t.Errorf("Render(v2) status = %q, want %q", status, surface.StatusUpdated)
	}
	if len(emitter.events) != 2 {
		t.Fatalf("emitted %d events, want 2", len(emitter.events))
	}
	first := emitter.events[0].data.(canvas.SurfaceChanged).Surface
	second := emitter.events[1].data.(canvas.SurfaceChanged).Surface
	if second.Title != "v2" || second.Revision <= first.Revision {
		t.Errorf("second event = {Title:%q Revision:%d}, want Title v2 and Revision > %d", second.Title, second.Revision, first.Revision)
	}
}

func TestRenderer_Render_EventDoesNotShareCallerPayload(t *testing.T) {
	emitter := &fakeEmitter{}
	renderer := canvas.NewRenderer("s1", surface.NewStore(), emitter)
	s := surface.Surface{ID: "chart", Kind: surface.KindVegaLite, Payload: json.RawMessage(`{"n":1}`)}
	if _, _, err := renderer.Render(s); err != nil {
		t.Fatalf("Render() error = %v", err)
	}

	s.Payload[5] = '9'

	if got := string(emitter.events[0].data.(canvas.SurfaceChanged).Surface.Payload); got != `{"n":1}` {
		t.Errorf("event Payload = %s, want {\"n\":1}", got)
	}
}

func TestRenderer_Render_ReturnsEmittedRevision(t *testing.T) {
	emitter := &fakeEmitter{}
	renderer := canvas.NewRenderer("s1", surface.NewStore(), emitter)
	s := surface.Surface{ID: "form", Kind: surface.KindA2UI, Payload: json.RawMessage(`[]`)}

	first, _, err := renderer.Render(s)
	if err != nil {
		t.Fatalf("Render(first) error = %v", err)
	}
	second, _, err := renderer.Render(s)
	if err != nil {
		t.Fatalf("Render(second) error = %v", err)
	}

	if len(emitter.events) != 2 {
		t.Fatalf("emitted %d events, want 2", len(emitter.events))
	}
	for i, got := range []surface.Surface{first, second} {
		if want := emitter.events[i].data.(canvas.SurfaceChanged).Surface.Revision; got.Revision != want || got.ID != "form" {
			t.Errorf("Render() #%d = {ID:%q Revision:%d}, want {ID:form Revision:%d}", i+1, got.ID, got.Revision, want)
		}
	}
	if second.Revision <= first.Revision {
		t.Errorf("second Revision = %d, want > %d", second.Revision, first.Revision)
	}
}

func TestService_Surfaces_FailsForUnknownSession(t *testing.T) {
	svc := canvas.NewService(stores{"s1": surface.NewStore()})

	got, err := svc.Surfaces("nope")
	if !errors.Is(err, errUnknown) {
		t.Errorf("Surfaces(nope) error = %v, want the lookup error", err)
	}
	if got != nil {
		t.Errorf("Surfaces(nope) = %v, want nil", got)
	}
}

func TestService_Surfaces_KeepsSessionsApart(t *testing.T) {
	a, b := surface.NewStore(), surface.NewStore()
	emitter := &fakeEmitter{}
	s := surface.Surface{ID: "chart", Kind: surface.KindVegaLite, Payload: json.RawMessage(`{}`)}
	if _, _, err := canvas.NewRenderer("a", a, emitter).Render(s); err != nil {
		t.Fatalf("Render() error = %v", err)
	}

	got, err := canvas.NewService(stores{"a": a, "b": b}).Surfaces("b")
	if err != nil || len(got) != 0 {
		t.Errorf("Surfaces(b) = %v, %v; want empty, nil", got, err)
	}
}
