// Package surface holds the canvas surfaces an agent renders.
//
// A surface is one card on the canvas. Rendering again with the same ID
// replaces the card in place; a new ID appends a new card.
package surface

import (
	"encoding/json"
	"errors"
	"fmt"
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
	}
	return nil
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
