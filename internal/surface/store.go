// Package surface holds the canvas surfaces an agent renders.
//
// A surface is one card on the canvas. Rendering again with the same ID
// replaces the card in place; a new ID appends a new card.
package surface

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"
)

// Kind is the payload format of a surface.
type Kind string

const (
	// KindA2UI is an A2UI v1.0 message payload.
	KindA2UI Kind = "a2ui"
	// KindVegaLite is a Vega-Lite spec payload.
	KindVegaLite Kind = "vega-lite"
	// KindWhiteboard is an interactive whiteboard diagram payload.
	KindWhiteboard Kind = "whiteboard"
	// KindTable is an interactive data table payload.
	KindTable Kind = "table"
	// KindKPI is a key performance indicator summary card payload.
	KindKPI Kind = "kpi"
	// KindKanban is an interactive kanban board payload.
	KindKanban Kind = "kanban"
	// KindDiff is a side-by-side or unified diff payload.
	KindDiff Kind = "diff"
	// KindMarkdown is a rich markdown document payload.
	KindMarkdown Kind = "markdown"
	// KindTimeline is a chronological timeline payload.
	KindTimeline Kind = "timeline"
	// KindMermaid is a Mermaid diagram payload.
	KindMermaid Kind = "mermaid"
	// KindLogs is a structured log viewer payload.
	KindLogs Kind = "logs"
	// KindChecklist is an interactive checklist payload.
	KindChecklist Kind = "checklist"
	// KindCalendar is a calendar events payload.
	KindCalendar Kind = "calendar"
	// KindCustomMod is an approved, sandboxed HTML/CSS/JS mod rendered in an
	// isolated iframe. Rejected by agent render_ui tool calls.
	KindCustomMod Kind = "custom-mod"
)

func (k Kind) isValid() bool {
	switch k {
	case KindA2UI, KindVegaLite, KindWhiteboard, KindTable,
		KindKPI, KindKanban, KindDiff, KindMarkdown, KindTimeline,
		KindMermaid, KindLogs, KindChecklist, KindCalendar,
		KindCustomMod:
		return true
	default:
		return false
	}
}

func (k Kind) isUserEditable() bool {
	switch k {
	case KindWhiteboard, KindKanban, KindChecklist:
		return true
	default:
		return false
	}
}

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

// ErrCanvasChanged means the delete selection no longer matches the canvas.
var ErrCanvasChanged = errors.New("canvas content changed")

// ErrWaitingForm means deleting the selection would leave an active form waiting.
var ErrWaitingForm = errors.New("canvas has a waiting form")

// Reference identifies a surface as seen by the user.
type Reference struct {
	ID       string `json:"id"`
	Revision uint64 `json:"revision"`
}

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

// Display determines where a surface can appear on the canvas.
type Display string

const (
	// DisplayCard places the surface in a page's grid.
	DisplayCard Display = "card"
	// DisplayPanel makes the surface available only in the detail panel.
	DisplayPanel Display = "panel"
)

// Surface is one card or detail panel on the canvas.
type Surface struct {
	ID      string          `json:"id"`
	Kind    Kind            `json:"kind"`
	Title   string          `json:"title,omitempty"`
	Payload json.RawMessage `json:"payload"`
	// Layout is the placement the agent asked for. Nil means no request;
	// Store keeps the previous Layout of the same ID unless it becomes a panel.
	Layout *Layout `json:"layout,omitempty"`
	// Empty Page keeps the previous page on an update. Panels have no page.
	Page string `json:"page,omitempty"`
	// Empty Display keeps the previous display on an update. Waiting forms are cards.
	Display Display `json:"display,omitempty"`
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
	case !s.Kind.isValid():
		return fmt.Errorf("%w: unknown kind %q", ErrInvalidSurface, s.Kind)
	case s.Input != "" && s.Input != InputWaiting:
		return fmt.Errorf("%w: input must be empty or %q, got %q", ErrInvalidSurface, InputWaiting, s.Input)
	case len(s.Payload) == 0:
		return fmt.Errorf("%w: payload is required", ErrInvalidSurface)
	case !json.Valid(s.Payload):
		return fmt.Errorf("%w: payload is not valid JSON", ErrInvalidSurface)
	}
	if err := s.validatePlacement(); err != nil {
		return err
	}
	return s.validatePayload()
}

func (s Surface) validatePayload() error {
	switch s.Kind {
	case KindVegaLite:
		return validateVegaLite(s.Payload)
	case KindWhiteboard:
		return validateWhiteboard(s.Payload)
	case KindTable:
		return validateTable(s.Payload)
	case KindKPI:
		return validateKPI(s.Payload)
	case KindKanban:
		return validateKanban(s.Payload)
	case KindDiff:
		return validateDiff(s.Payload)
	case KindMarkdown:
		return validateMarkdown(s.Payload)
	case KindTimeline:
		return validateTimeline(s.Payload)
	case KindMermaid:
		return validateMermaid(s.Payload)
	case KindLogs:
		return validateLogs(s.Payload)
	case KindChecklist:
		return validateChecklist(s.Payload)
	case KindCalendar:
		return validateCalendar(s.Payload)
	case KindA2UI, KindCustomMod:
		return nil
	}
	return nil
}

// validateNew adds the checks that apply only to a new surface from the
// agent, not to a saved one: a session saved before a check was added still
// restores (spec §4.8).
func (s Surface) validateNew() error {
	if err := s.Validate(); err != nil {
		return err
	}
	// The backend does not check A2UI content (spec §5.1), only that the
	// payload is a message list.
	if p := bytes.TrimLeft(s.Payload, " \t\r\n"); s.Kind == KindA2UI && p[0] != '[' {
		return fmt.Errorf("%w: a2ui payload must be a JSON array of A2UI messages", ErrInvalidSurface)
	}
	return nil
}

func (s Surface) validatePlacement() error {
	switch {
	case s.Page != "" && (!utf8.ValidString(s.Page) || utf8.RuneCountInString(s.Page) > 40 ||
		strings.TrimSpace(s.Page) != s.Page || strings.ContainsFunc(s.Page, unicode.IsControl)):
		return fmt.Errorf("%w: page must be 1–40 characters without surrounding whitespace or control characters", ErrInvalidSurface)
	case s.Display != "" && s.Display != DisplayCard && s.Display != DisplayPanel:
		return fmt.Errorf("%w: display must be card or panel", ErrInvalidSurface)
	case s.Display == DisplayPanel && s.Input != "":
		return fmt.Errorf("%w: a form must be displayed as a card", ErrInvalidSurface)
	case s.Display == DisplayPanel && (s.Page != "" || s.Layout != nil):
		return fmt.Errorf("%w: page and layout are only allowed for card display", ErrInvalidSurface)
	case s.Layout != nil:
		return s.Layout.validate()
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

// validateWhiteboard refuses a payload that is not a JSON object, has a
// non-array "elements" field, or contains any "url" key.
func validateWhiteboard(payload json.RawMessage) error {
	var spec any
	if err := json.Unmarshal(payload, &spec); err != nil {
		return fmt.Errorf("%w: decode whiteboard payload: %w", ErrInvalidSurface, err)
	}
	obj, ok := spec.(map[string]any)
	if !ok {
		return fmt.Errorf("%w: whiteboard payload must be a JSON object", ErrInvalidSurface)
	}
	if elems, exists := obj["elements"]; exists {
		if _, ok := elems.([]any); !ok {
			return fmt.Errorf("%w: whiteboard elements must be a JSON array", ErrInvalidSurface)
		}
	}
	if path, ok := findURL(spec, ""); ok {
		return fmt.Errorf("%w: whiteboard payload must not load external data: remove %q", ErrInvalidSurface, path)
	}
	return nil
}

// validateTable refuses a payload that is not a JSON object, is missing
// "rows", has a non-array "rows" field, or has a non-array "columns" field.
func validateTable(payload json.RawMessage) error {
	var spec any
	if err := json.Unmarshal(payload, &spec); err != nil {
		return fmt.Errorf("%w: decode table payload: %w", ErrInvalidSurface, err)
	}
	obj, ok := spec.(map[string]any)
	if !ok {
		return fmt.Errorf("%w: table payload must be a JSON object", ErrInvalidSurface)
	}
	rows, exists := obj["rows"]
	if !exists {
		return fmt.Errorf("%w: table payload must contain rows", ErrInvalidSurface)
	}
	if _, ok := rows.([]any); !ok {
		return fmt.Errorf("%w: table rows must be a JSON array", ErrInvalidSurface)
	}
	if cols, exists := obj["columns"]; exists {
		if _, ok := cols.([]any); !ok {
			return fmt.Errorf("%w: table columns must be a JSON array", ErrInvalidSurface)
		}
	}
	return nil
}

func decodeObject(kind string, payload json.RawMessage) (map[string]any, error) {
	var spec any
	if err := json.Unmarshal(payload, &spec); err != nil {
		return nil, fmt.Errorf("%w: decode %s payload: %w", ErrInvalidSurface, kind, err)
	}
	obj, ok := spec.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("%w: %s payload must be a JSON object", ErrInvalidSurface, kind)
	}
	return obj, nil
}

func requireArrayField(kind string, obj map[string]any, key string) error {
	val, exists := obj[key]
	if !exists {
		return fmt.Errorf("%w: %s payload must contain %s", ErrInvalidSurface, kind, key)
	}
	if _, ok := val.([]any); !ok {
		return fmt.Errorf("%w: %s %s must be a JSON array", ErrInvalidSurface, kind, key)
	}
	return nil
}

func validateKPI(payload json.RawMessage) error {
	obj, err := decodeObject(string(KindKPI), payload)
	if err != nil {
		return err
	}
	return requireArrayField(string(KindKPI), obj, "items")
}

func validateKanban(payload json.RawMessage) error {
	obj, err := decodeObject(string(KindKanban), payload)
	if err != nil {
		return err
	}
	return requireArrayField(string(KindKanban), obj, "columns")
}

func validateDiff(payload json.RawMessage) error {
	obj, err := decodeObject(string(KindDiff), payload)
	if err != nil {
		return err
	}
	if _, hasJSON := obj["json"]; hasJSON {
		return nil
	}
	_, hasBefore := obj["before"].(string)
	_, hasAfter := obj["after"].(string)
	if hasBefore && hasAfter {
		return nil
	}
	return fmt.Errorf("%w: diff payload must contain before and after strings, or json", ErrInvalidSurface)
}

func validateMarkdown(payload json.RawMessage) error {
	obj, err := decodeObject(string(KindMarkdown), payload)
	if err != nil {
		return err
	}
	if _, ok := obj["content"].(string); !ok {
		return fmt.Errorf("%w: markdown payload must contain content string", ErrInvalidSurface)
	}
	return nil
}

func validateTimeline(payload json.RawMessage) error {
	obj, err := decodeObject(string(KindTimeline), payload)
	if err != nil {
		return err
	}
	return requireArrayField(string(KindTimeline), obj, "items")
}

func validateMermaid(payload json.RawMessage) error {
	obj, err := decodeObject(string(KindMermaid), payload)
	if err != nil {
		return err
	}
	code, ok := obj["code"].(string)
	if !ok || strings.TrimSpace(code) == "" {
		return fmt.Errorf("%w: mermaid payload must contain non-empty code string", ErrInvalidSurface)
	}
	return nil
}

func validateLogs(payload json.RawMessage) error {
	obj, err := decodeObject(string(KindLogs), payload)
	if err != nil {
		return err
	}
	return requireArrayField(string(KindLogs), obj, "entries")
}

func validateChecklist(payload json.RawMessage) error {
	obj, err := decodeObject(string(KindChecklist), payload)
	if err != nil {
		return err
	}
	return requireArrayField(string(KindChecklist), obj, "items")
}

func validateCalendar(payload json.RawMessage) error {
	obj, err := decodeObject(string(KindCalendar), payload)
	if err != nil {
		return err
	}
	return requireArrayField(string(KindCalendar), obj, "events")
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
	changes  map[string]chan struct{}
	deleted  []Surface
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
		// Validate saved ended forms using the same rules as waiting forms.
		check := s
		switch s.Input {
		case "", InputWaiting:
		case InputSubmitted, InputCancelled, InputTimeout:
			check.Input = InputWaiting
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
		if s.Display == "" {
			s.Display = DisplayCard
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
	if err := s.validateNew(); err != nil {
		return Surface{}, "", err
	}
	s.Payload = slices.Clone(s.Payload)
	s.Layout = cloneLayout(s.Layout)

	st.mu.Lock()
	defer st.mu.Unlock()

	prev, exists := st.byID[s.ID]
	if s.Input == InputWaiting {
		s.Display = DisplayCard
	} else if s.Display == "" {
		s.Display = prev.Display
		if s.Display == "" {
			s.Display = DisplayCard
		}
	}
	if s.Display == DisplayPanel {
		if s.Layout != nil || s.Page != "" {
			return Surface{}, "", fmt.Errorf("%w: page and layout are only allowed for card display", ErrInvalidSurface)
		}
	} else {
		if s.Layout == nil {
			s.Layout = prev.Layout
		}
		if s.Page == "" {
			s.Page = prev.Page
		}
	}
	st.revision++
	s.Revision = st.revision
	st.notifyChange(s.ID)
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

// UpdatePayload replaces the payload of an existing user-editable surface in
// place, bumps the store revision, and returns a cloned copy.
func (st *Store) UpdatePayload(id string, payload json.RawMessage) (Surface, error) {
	st.mu.Lock()
	defer st.mu.Unlock()

	prev, exists := st.byID[id]
	if !exists {
		return Surface{}, ErrCanvasChanged
	}
	if !prev.Kind.isUserEditable() {
		return Surface{}, fmt.Errorf("%w: surface kind %q cannot be edited", ErrInvalidSurface, prev.Kind)
	}

	updated := prev
	updated.Payload = slices.Clone(payload)
	updated.Layout = cloneLayout(prev.Layout)
	if err := updated.Validate(); err != nil {
		return Surface{}, err
	}

	st.revision++
	updated.Revision = st.revision
	st.byID[id] = updated
	st.notifyChange(id)

	updated.Payload = slices.Clone(updated.Payload)
	updated.Layout = cloneLayout(updated.Layout)
	return updated, nil
}

// DeletePage removes the page's cards atomically if the confirmed revisions still match.
func (st *Store) DeletePage(page string, cards []Reference) error {
	st.mu.Lock()
	defer st.mu.Unlock()
	var current []Reference
	for _, id := range st.order {
		s := st.byID[id]
		if s.Display != DisplayPanel && s.Page == page {
			if s.Input == InputWaiting {
				return ErrWaitingForm
			}
			current = append(current, Reference{ID: id, Revision: s.Revision})
		}
	}
	confirmed := make(map[string]uint64, len(cards))
	for _, card := range cards {
		confirmed[card.ID] = card.Revision
	}
	if len(current) == 0 || len(current) != len(cards) || len(confirmed) != len(cards) {
		return ErrCanvasChanged
	}
	for _, card := range current {
		if confirmed[card.ID] != card.Revision {
			return ErrCanvasChanged
		}
	}
	st.deleted = make([]Surface, 0, len(current))
	for _, card := range current {
		st.deleted = append(st.deleted, st.byID[card.ID])
		st.remove(card.ID)
	}
	st.order = slices.DeleteFunc(st.order, func(id string) bool {
		_, exists := st.byID[id]
		return !exists
	})
	return nil
}

// DeletePanel removes a panel surface if its confirmed revision still matches.
func (st *Store) DeletePanel(panel Reference) error {
	return st.deleteSurface(panel, DisplayPanel)
}

// DeleteCard removes a card if its confirmed revision still matches.
func (st *Store) DeleteCard(card Reference) error {
	return st.deleteSurface(card, DisplayCard)
}

func (st *Store) deleteSurface(ref Reference, display Display) error {
	st.mu.Lock()
	defer st.mu.Unlock()
	s, ok := st.byID[ref.ID]
	if !ok || s.Display != display || s.Revision != ref.Revision {
		return ErrCanvasChanged
	}
	if s.Input == InputWaiting {
		return ErrWaitingForm
	}
	st.deleted = []Surface{s}
	st.remove(ref.ID)
	i := slices.Index(st.order, ref.ID)
	st.order = slices.Delete(st.order, i, i+1)
	return nil
}

// UndoDelete restores the last deletion as new revisions, unless an ID was reused.
func (st *Store) UndoDelete() ([]Surface, error) {
	st.mu.Lock()
	defer st.mu.Unlock()
	if len(st.deleted) == 0 {
		return nil, ErrCanvasChanged
	}
	for _, s := range st.deleted {
		if _, exists := st.byID[s.ID]; exists {
			return nil, ErrCanvasChanged
		}
	}
	restored := make([]Surface, 0, len(st.deleted))
	for _, s := range st.deleted {
		st.revision++
		s.Revision = st.revision
		st.byID[s.ID] = s
		st.order = append(st.order, s.ID)
		s.Payload = slices.Clone(s.Payload)
		s.Layout = cloneLayout(s.Layout)
		restored = append(restored, s)
	}
	st.deleted = nil
	return restored, nil
}

func (st *Store) remove(id string) {
	delete(st.byID, id)
	st.notifyChange(id)
}

func (st *Store) notifyChange(id string) {
	if changed := st.changes[id]; changed != nil {
		close(changed)
		delete(st.changes, id)
	}
}

// Observe returns the current surface and a signal for its next redraw.
func (st *Store) Observe(id string, revision uint64) (Surface, <-chan struct{}, bool) {
	st.mu.Lock()
	defer st.mu.Unlock()
	s, ok := st.byID[id]
	if !ok || s.Revision != revision {
		return Surface{}, nil, false
	}
	if st.changes == nil {
		st.changes = make(map[string]chan struct{})
	}
	if st.changes[id] == nil {
		st.changes[id] = make(chan struct{})
	}
	s.Payload = slices.Clone(s.Payload)
	s.Layout = cloneLayout(s.Layout)
	return s, st.changes[id], true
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
