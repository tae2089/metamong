// Package canvas connects the surface store to the Wails frontend.
//
// Two types split the trust boundary:
//   - Service is bound to the frontend and is read-only.
//   - Renderer is used by the backend (for example the MCP server) to change surfaces.
//
// Never add a method to Service that changes state: every exported method on a
// bound service is callable from the webview.
package canvas

import (
	"fmt"

	"github.com/doodlincorp/metamong/internal/surface"
)

// EventSurfaceChanged is emitted with SurfaceChanged after each successful
// render. Concurrent renders may emit out of order; the frontend keeps the
// highest Revision per session and ID.
const EventSurfaceChanged = "surface:changed"

// SurfaceChanged is the surface:changed payload (spec §4.5).
type SurfaceChanged struct {
	SessionID string          `json:"session_id"`
	Surface   surface.Surface `json:"surface"`
}

// Emitter sends events to the frontend. *application.EventManager satisfies it.
type Emitter interface {
	Emit(name string, data ...any) bool
}

// Stores finds the surface store of a session.
type Stores interface {
	Store(sessionID string) (*surface.Store, error)
}

// Service is the frontend-facing, read-only canvas API.
type Service struct {
	stores Stores
}

// NewService returns a Service that reads the stores found by stores.
func NewService(stores Stores) *Service {
	return &Service{stores: stores}
}

// Surfaces returns the surfaces of one session in creation order. The
// frontend calls it on load. It returns the lookup error for a session that
// stores does not know.
func (s *Service) Surfaces(sessionID string) ([]surface.Surface, error) {
	st, err := s.stores.Store(sessionID)
	if err != nil {
		return nil, fmt.Errorf("list surfaces: %w", err)
	}
	return st.List(), nil
}

// Renderer applies render requests for one session and notifies the
// frontend.
type Renderer struct {
	sessionID string
	store     *surface.Store
	emitter   Emitter
}

// NewRenderer returns a Renderer that writes to store and notifies emitter
// with sessionID.
func NewRenderer(sessionID string, store *surface.Store, emitter Emitter) *Renderer {
	return &Renderer{sessionID: sessionID, store: store, emitter: emitter}
}

// Render stores s, emits the stored copy as EventSurfaceChanged, and returns
// that copy with its assigned revision.
func (r *Renderer) Render(s surface.Surface) (surface.Surface, surface.Status, error) {
	stored, status, err := r.store.Upsert(s)
	if err != nil {
		return surface.Surface{}, "", fmt.Errorf("render surface: %w", err)
	}
	r.emitter.Emit(EventSurfaceChanged, SurfaceChanged{SessionID: r.sessionID, Surface: stored})
	return stored, status, nil
}
