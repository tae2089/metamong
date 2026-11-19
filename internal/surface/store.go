// Package surface holds the canvas surfaces an agent renders.
//
// A surface is one card on the canvas. Rendering again with the same ID
// replaces the card in place; a new ID appends a new card.
package surface

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"sync"
)

// Kind is the payload format of a surface.
type Kind string

const (
	// KindA2UI is an A2UI v1.0 message payload.
	KindA2UI Kind = "a2ui"
	// KindVegaLite is a Vega-Lite spec payload.
	KindVegaLite Kind = "vega-lite"
)

// Status reports whether an upsert created or updated a surface.
type Status string

const (
	// StatusCreated means the ID was new and the surface was appended.
	StatusCreated Status = "created"
	// StatusUpdated means the ID existed and the surface was replaced in place.
	StatusUpdated Status = "updated"
)

// InputState is the form state of a surface drawn by request_input
// (docs/spec.md §5.2). The zero value means the surface is not a form.
type InputState string

const (
	// InputWaiting means the form takes input.
	InputWaiting InputState = "waiting"
	// InputSubmitted means the user submitted the form.
	InputSubmitted InputState = "submitted"
	// InputCancelled means the request ended without values.
	InputCancelled InputState = "cancelled"
	// InputTimeout means the wait limit passed.
	InputTimeout InputState = "timeout"
)

// ErrInvalidSurface is returned when a surface fails validation.
var ErrInvalidSurface = errors.New("invalid surface")

// Grid bounds of a Layout (docs/spec.md §5.1). The canvas has gridColumns columns.
const (
	gridColumns = 12
	minLayoutW  = 2
	minLayoutH  = 2
	maxLayoutH  = 40
	maxLayoutY  = 1000
)

// Layout places a card on the canvas grid (docs/spec.md §4.9). X and W count
// columns from the left, Y and H count rows from the top.
type Layout struct {
	X int `json:"x"`
	Y int `json:"y"`
	W int `json:"w"`
	H int `json:"h"`
}

// validate reports the first value outside the grid.
func (l Layout) validate() error {
	switch {
	case l.X < 0 || l.X >= gridColumns:
		return fmt.Errorf("%w: layout.x must be 0-%d, got %d", ErrInvalidSurface, gridColumns-1, l.X)
	case l.Y < 0 || l.Y > maxLayoutY:
		return fmt.Errorf("%w: layout.y must be 0-%d, got %d", ErrInvalidSurface, maxLayoutY, l.Y)
	case l.W < minLayoutW || l.W > gridColumns:
		return fmt.Errorf("%w: layout.w must be %d-%d, got %d", ErrInvalidSurface, minLayoutW, gridColumns, l.W)
	case l.H < minLayoutH || l.H > maxLayoutH:
		return fmt.Errorf("%w: layout.h must be %d-%d, got %d", ErrInvalidSurface, minLayoutH, maxLayoutH, l.H)
	case l.X+l.W > gridColumns:
		return fmt.Errorf("%w: layout.x + layout.w must be at most %d, got %d", ErrInvalidSurface, gridColumns, l.X+l.W)
	}
	return nil
}

// Surface is one card on the canvas.
type Surface struct {
	ID      string          `json:"id"`
	Kind    Kind            `json:"kind"`
	Title   string          `json:"title,omitempty"`
	Payload json.RawMessage `json:"payload"`
	// Layout is the placement the agent asked for. Nil means no request;
	// Store keeps the previous Layout of the same ID then.
	Layout *Layout `json:"layout,omitempty"`
	// Revision is assigned by Store and grows on every write to any surface.
	// Readers keep the surface with the highest Revision, so events that
	// arrive out of order or after a snapshot never roll a card back.
	Revision uint64 `json:"revision"`
	// Input is the form state. A new surface is either not a form or
	// InputWaiting; only Store.CloseInput ends a form.
	Input InputState `json:"input,omitempty"`
}

// Validate checks that the surface can be stored and rendered.
func (s Surface) Validate() error {
	switch {
	case s.ID == "":
		return fmt.Errorf("%w: id is required", ErrInvalidSurface)
	case s.Kind != KindA2UI && s.Kind != KindVegaLite:
		return fmt.Errorf("%w: unknown kind %q", ErrInvalidSurface, s.Kind)
	case s.Input != "" && s.Input != InputWaiting:
		return fmt.Errorf("%w: input must be empty or %q, got %q", ErrInvalidSurface, InputWaiting, s.Input)
	case len(s.Payload) == 0:
		return fmt.Errorf("%w: payload is required", ErrInvalidSurface)
	case !json.Valid(s.Payload):
		return fmt.Errorf("%w: payload is not valid JSON", ErrInvalidSurface)
	case s.Layout != nil:
		if err := s.Layout.validate(); err != nil {
			return err
		}
	}
	if s.Kind == KindVegaLite {
		return validateVegaLite(s.Payload)
	}
	return nil
}

// validateVegaLite refuses a spec that is not an object or that has a "url"
// key anywhere, so a chart cannot load external data (docs/spec.md §5.3).
// Vega reads "url" in many places, so the check does not look at position.
func validateVegaLite(payload json.RawMessage) error {
	var spec any
	if err := json.Unmarshal(payload, &spec); err != nil {
		return fmt.Errorf("%w: decode vega-lite payload: %w", ErrInvalidSurface, err)
	}
	if _, ok := spec.(map[string]any); !ok {
		return fmt.Errorf("%w: vega-lite payload must be a JSON object", ErrInvalidSurface)
	}
	if path, ok := findURL(spec, ""); ok {
		return fmt.Errorf("%w: vega-lite payload must not load external data: remove %q and put the data in data.values (a row field named url must be renamed too)", ErrInvalidSurface, path)
	}
	return nil
}

// findURL returns the path of the first "url" key in v, visiting object
// keys in sorted order so the reported path is stable.
func findURL(v any, path string) (string, bool) {
	switch v := v.(type) {
	case map[string]any:
		for _, k := range slices.Sorted(maps.Keys(v)) {
			p := k
			if path != "" {
				p = path + "." + k
			}
			if k == "url" {
				return p, true
			}
			if found, ok := findURL(v[k], p); ok {
				return found, true
			}
		}
	case []any:
		for i, e := range v {
			if found, ok := findURL(e, fmt.Sprintf("%s[%d]", path, i)); ok {
				return found, true
			}
		}
	}
	return "", false
}

// Store keeps surfaces in memory in creation order. It is safe for concurrent use.
type Store struct {
	mu       sync.RWMutex
	revision uint64
	order    []string
	byID     map[string]Surface
}

// NewStore returns an empty Store.
func NewStore() *Store {
	return &Store{byID: make(map[string]Surface)}
}

// RestoreStore returns a Store that holds saved surfaces in their order with
// their revisions (spec §4.8). Each surface must pass Validate, have a
// revision, and an ID that is not repeated. A waiting form comes back
// cancelled, because no request waits for it after a restore. The next
// Upsert gets a revision above every saved one.
func RestoreStore(saved []Surface) (*Store, error) {
	st := NewStore()
	for i, s := range saved {
		// Validate rejects an ended input on a new render, but a saved form
		// may have ended, so check a copy without it.
		check := s
		switch s.Input {
		case "", InputWaiting:
		case InputSubmitted, InputCancelled, InputTimeout:
			check.Input = ""
		default:
			return nil, fmt.Errorf("%w: surface %d: unknown input %q", ErrInvalidSurface, i, s.Input)
		}
		if err := check.Validate(); err != nil {
			return nil, fmt.Errorf("surface %d: %w", i, err)
		}
		if s.Revision == 0 {
			return nil, fmt.Errorf("%w: surface %d: revision is required", ErrInvalidSurface, i)
		}
		if _, dup := st.byID[s.ID]; dup {
			return nil, fmt.Errorf("%w: surface %d: id %q repeats", ErrInvalidSurface, i, s.ID)
		}
		if s.Input == InputWaiting {
			s.Input = InputCancelled
		}
		s.Payload = slices.Clone(s.Payload)
		s.Layout = cloneLayout(s.Layout)
		st.byID[s.ID] = s
		st.order = append(st.order, s.ID)
		st.revision = max(st.revision, s.Revision)
	}
	return st, nil
}

// Upsert stores s and returns a copy of the stored surface with its new
// Revision. A known ID keeps its position and gets the new content.
func (st *Store) Upsert(s Surface) (Surface, Status, error) {
	if err := s.Validate(); err != nil {
		return Surface{}, "", err
	}
	s.Payload = slices.Clone(s.Payload)
	s.Layout = cloneLayout(s.Layout)

	st.mu.Lock()
	defer st.mu.Unlock()

	st.revision++
	s.Revision = st.revision
	prev, exists := st.byID[s.ID]
	if s.Layout == nil {
		s.Layout = prev.Layout
	}
	st.byID[s.ID] = s
	status := StatusUpdated
	if !exists {
		st.order = append(st.order, s.ID)
		status = StatusCreated
	}
	s.Payload = slices.Clone(s.Payload)
	s.Layout = cloneLayout(s.Layout)
	return s, status, nil
}

// cloneLayout copies l so the store and its callers never share one.
func cloneLayout(l *Layout) *Layout {
	if l == nil {
		return nil
	}
	c := *l
	return &c
}

// CloseInput ends the waiting form id at revision with state and reports
// whether it did. It keeps the revision, so the result still matches the form
// on screen. It does nothing when the surface was drawn again since, is not a
// waiting form, or state is not an ended state.
func (st *Store) CloseInput(id string, revision uint64, state InputState) bool {
	if state != InputSubmitted && state != InputCancelled && state != InputTimeout {
		return false
	}
	st.mu.Lock()
	defer st.mu.Unlock()

	s, ok := st.byID[id]
	if !ok || s.Revision != revision || s.Input != InputWaiting {
		return false
	}
	s.Input = state
	st.byID[id] = s
	return true
}

// List returns a copy of all surfaces in creation order.
func (st *Store) List() []Surface {
	st.mu.RLock()
	defer st.mu.RUnlock()

	out := make([]Surface, len(st.order))
	for i, id := range st.order {
		s := st.byID[id]
		s.Payload = slices.Clone(s.Payload)
		s.Layout = cloneLayout(s.Layout)
		out[i] = s
	}
	return out
}
