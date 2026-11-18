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

// ErrInvalidSurface is returned when a surface fails validation.
var ErrInvalidSurface = errors.New("invalid surface")

// Surface is one card on the canvas.
type Surface struct {
	ID      string          `json:"id"`
	Kind    Kind            `json:"kind"`
	Title   string          `json:"title,omitempty"`
	Payload json.RawMessage `json:"payload"`
	// Revision is assigned by Store and grows on every write to any surface.
	// Readers keep the surface with the highest Revision, so events that
	// arrive out of order or after a snapshot never roll a card back.
	Revision uint64 `json:"revision"`
}

// Validate checks that the surface can be stored and rendered.
func (s Surface) Validate() error {
	switch {
	case s.ID == "":
		return fmt.Errorf("%w: id is required", ErrInvalidSurface)
	case s.Kind != KindA2UI && s.Kind != KindVegaLite:
		return fmt.Errorf("%w: unknown kind %q", ErrInvalidSurface, s.Kind)
	case len(s.Payload) == 0:
		return fmt.Errorf("%w: payload is required", ErrInvalidSurface)
	case !json.Valid(s.Payload):
		return fmt.Errorf("%w: payload is not valid JSON", ErrInvalidSurface)
	case s.Kind == KindVegaLite:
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

// Upsert stores s and returns a copy of the stored surface with its new
// Revision. A known ID keeps its position and gets the new content.
func (st *Store) Upsert(s Surface) (Surface, Status, error) {
	if err := s.Validate(); err != nil {
		return Surface{}, "", err
	}
	s.Payload = slices.Clone(s.Payload)

	st.mu.Lock()
	defer st.mu.Unlock()

	st.revision++
	s.Revision = st.revision
	_, exists := st.byID[s.ID]
	st.byID[s.ID] = s
	status := StatusUpdated
	if !exists {
		st.order = append(st.order, s.ID)
		status = StatusCreated
	}
	s.Payload = slices.Clone(s.Payload)
	return s, status, nil
}

// List returns a copy of all surfaces in creation order.
func (st *Store) List() []Surface {
	st.mu.RLock()
	defer st.mu.RUnlock()

	out := make([]Surface, len(st.order))
	for i, id := range st.order {
		s := st.byID[id]
		s.Payload = slices.Clone(s.Payload)
		out[i] = s
	}
	return out
}
