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

// EventSurfaceChanged is emitted with the stored surface.Surface after each
// successful render. Concurrent renders may emit out of order; the frontend
// keeps the highest Revision per ID.
const EventSurfaceChanged = "surface:changed"

// Emitter sends events to the frontend. *application.EventManager satisfies it.
type Emitter interface {
	Emit(name string, data ...any) bool
}

// Service is the frontend-facing, read-only canvas API.
type Service struct {
	store *surface.Store
}

// NewService returns a Service backed by store.
func NewService(store *surface.Store) *Service {
	return &Service{store: store}
}

// Surfaces returns all surfaces in creation order. The frontend calls it on load.
func (s *Service) Surfaces() []surface.Surface {
	return s.store.List()
}

// Renderer applies render requests and notifies the frontend.
type Renderer struct {
	store   *surface.Store
	emitter Emitter
}

// NewRenderer returns a Renderer that writes to store and notifies emitter.
func NewRenderer(store *surface.Store, emitter Emitter) *Renderer {
	return &Renderer{store: store, emitter: emitter}
}

// Render stores s, emits the stored copy as EventSurfaceChanged, and returns
// that copy with its assigned revision.
func (r *Renderer) Render(s surface.Surface) (surface.Surface, surface.Status, error) {
	stored, status, err := r.store.Upsert(s)
	if err != nil {
		return surface.Surface{}, "", fmt.Errorf("render surface: %w", err)
	}
	r.emitter.Emit(EventSurfaceChanged, stored)
	return stored, status, nil
}
