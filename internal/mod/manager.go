package mod

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/tae2089/metamong/internal/surface"
	"github.com/tae2089/metamong/internal/uierr"
)

// EventModChanged is emitted when a mod is created, updated, refreshed, or deleted.
const EventModChanged = "mod:changed"

const fetchTimeout = 15 * time.Second

// Fetcher executes a user-registered read-only Canvas API operation.
type Fetcher interface {
	Fetch(ctx context.Context, operation string, args map[string]any) (any, error)
	ListOperations() []string
}

// Target reads source cards and writes rendered mod surfaces onto a session canvas.
type Target interface {
	Store(sessionID string) (*surface.Store, error)
	RenderSurface(sessionID string, s surface.Surface) (surface.Surface, error)
}

// Emitter broadcasts mod state changes to the frontend.
type Emitter interface {
	Emit(name string, data ...any) bool
}

// StatusView combines a Mod definition with its live polling state and pending
// approval diff (for custom mods).
type StatusView struct {
	Mod           Mod        `json:"mod"`
	Running       bool       `json:"running"`
	NeedsApproval bool       `json:"needs_approval"`
	PendingDiff   []DiffLine `json:"pending_diff,omitempty"`
	LastUpdated   string     `json:"last_updated,omitempty"`
	LastError     string     `json:"last_error,omitempty"`
}

type modEntry struct {
	mod         Mod
	sessionID   string
	running     bool
	lastUpdated string
	lastError   string
	cancel      context.CancelFunc
	inFlight    bool
}

// Manager owns all declarative mods and their background refresh loops.
type Manager struct {
	store   *fileStore
	fetcher Fetcher
	target  Target
	emit    Emitter

	mu      sync.Mutex
	order   []string
	entries map[string]*modEntry
	closed  bool
	wg      sync.WaitGroup
}

// OpenManager loads saved mods from dir and returns a ready Manager.
func OpenManager(dir string, fetcher Fetcher, target Target, emit Emitter) (*Manager, error) {
	fs, err := openFileStore(dir)
	if err != nil {
		return nil, err
	}
	m := &Manager{
		store:   fs,
		fetcher: fetcher,
		target:  target,
		emit:    emit,
		entries: make(map[string]*modEntry),
	}
	for _, loaded := range fs.loadAll() {
		// Mods loaded on startup stay paused until attached to an active session.
		loaded.Enabled = false
		m.order = append(m.order, loaded.ID)
		m.entries[loaded.ID] = &modEntry{mod: loaded}
	}
	return m, nil
}

// Service returns the Wails-bound Service facade.
func (m *Manager) Service() *Service {
	return &Service{mgr: m}
}

// Close stops every running mod poller and waits for goroutines to exit.
func (m *Manager) Close() {
	m.mu.Lock()
	m.closed = true
	for _, e := range m.entries {
		if e.cancel != nil {
			e.cancel()
			e.cancel = nil
			e.running = false
		}
	}
	m.mu.Unlock()
	m.wg.Wait()
}

func (m *Manager) emitChange() {
	if m.emit != nil {
		m.emit.Emit(EventModChanged, m.listViews())
	}
}

func buildStatusView(e *modEntry) StatusView {
	needs := !e.mod.IsApproved()
	var diff []DiffLine
	if needs && e.mod.EffectiveType() == TypeCustom {
		diff = BuildDiff(e.mod.PreviousCode, e.mod.Code)
	}
	return StatusView{
		Mod:           e.mod,
		Running:       e.running,
		NeedsApproval: needs,
		PendingDiff:   diff,
		LastUpdated:   e.lastUpdated,
		LastError:     e.lastError,
	}
}

func (m *Manager) listViews() []StatusView {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]StatusView, 0, len(m.order))
	for _, id := range m.order {
		if e := m.entries[id]; e != nil {
			out = append(out, buildStatusView(e))
		}
	}
	return out
}

func (m *Manager) startLoopLocked(e *modEntry, sessionID string) {
	if e.cancel != nil {
		e.cancel()
		e.cancel = nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	e.cancel = cancel
	e.sessionID = sessionID
	e.running = true
	e.mod.Enabled = true
	id := e.mod.ID
	interval := time.Duration(e.mod.IntervalSeconds) * time.Second

	m.wg.Go(func() {
		m.pollOnce(ctx, id, sessionID)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				m.pollOnce(ctx, id, sessionID)
			}
		}
	})
}

func (m *Manager) pollOnce(ctx context.Context, modID, sessionID string) {
	m.mu.Lock()
	e := m.entries[modID]
	if e == nil || e.inFlight || m.closed {
		m.mu.Unlock()
		return
	}
	e.inFlight = true
	modCopy := e.mod
	m.mu.Unlock()

	defer func() {
		m.mu.Lock()
		if cur := m.entries[modID]; cur != nil {
			cur.inFlight = false
		}
		m.mu.Unlock()
	}()

	if m.target == nil || !modCopy.IsApproved() {
		return
	}

	var (
		payload json.RawMessage
		err     error
	)
	if modCopy.EffectiveType() == TypeCustom {
		payload, err = m.buildCustomPayload(ctx, modCopy)
	} else {
		payload, err = m.buildDeclarativePayload(ctx, modCopy)
	}
	if err == nil {
		_, err = m.target.RenderSurface(sessionID, surface.Surface{
			ID:      modCopy.SurfaceID(),
			Kind:    modCopy.Kind,
			Title:   modCopy.Title,
			Payload: payload,
			Display: surface.DisplayCard,
		})
	}

	m.mu.Lock()
	if cur := m.entries[modID]; cur != nil {
		if err != nil {
			cur.lastError = err.Error()
		} else {
			cur.lastError = ""
			cur.lastUpdated = time.Now().UTC().Format(time.RFC3339)
		}
	}
	m.mu.Unlock()
	m.emitChange()
}

func (m *Manager) buildDeclarativePayload(ctx context.Context, modCopy Mod) (json.RawMessage, error) {
	if m.fetcher == nil {
		return nil, uierr.New("mod_unavailable", "API fetcher is unavailable")
	}
	fetchCtx, cancel := context.WithTimeout(ctx, fetchTimeout)
	defer cancel()
	result, err := m.fetcher.Fetch(fetchCtx, modCopy.Operation, modCopy.Arguments)
	if err != nil {
		return nil, err
	}
	return InjectData(modCopy.Kind, modCopy.SurfaceID(), modCopy.Template, modCopy.DataPath, result)
}

func (m *Manager) buildCustomPayload(ctx context.Context, modCopy Mod) (json.RawMessage, error) {
	var data any
	if modCopy.Operation != "" && m.fetcher != nil {
		fetchCtx, cancel := context.WithTimeout(ctx, fetchTimeout)
		defer cancel()
		fetched, err := m.fetcher.Fetch(fetchCtx, modCopy.Operation, modCopy.Arguments)
		if err != nil {
			return nil, err
		}
		data = fetched
	}
	return json.Marshal(struct {
		ModID    string `json:"mod_id"`
		CodeHash string `json:"code_hash"`
		HTML     string `json:"html"`
		Data     any    `json:"data,omitempty"`
	}{
		ModID:    modCopy.ID,
		CodeHash: CodeHash(modCopy.Code),
		HTML:     modCopy.Code,
		Data:     data,
	})
}

// Service is bound to the frontend via Wails for managing Declarative Mods.
type Service struct {
	mgr *Manager
}

// List returns all saved mods and their live polling status.
func (s *Service) List() []StatusView {
	return s.mgr.listViews()
}

// Operations returns the registered Canvas API operation names available as data sources.
func (s *Service) Operations() []string {
	if s.mgr.fetcher == nil {
		return []string{}
	}
	ops := s.mgr.fetcher.ListOperations()
	if ops == nil {
		return []string{}
	}
	return ops
}

// PromoteFromCard saves an existing canvas card as a new declarative mod.
// The mod starts unapproved and disabled until the user explicitly approves it.
func (s *Service) PromoteFromCard(
	sessionID, surfaceID, id, title, operation string,
	args map[string]any,
	dataPath string,
	intervalSeconds int,
) (StatusView, error) {
	if s.mgr.target == nil {
		return StatusView{}, uierr.New("mod_unavailable", "canvas store is unavailable")
	}
	st, err := s.mgr.target.Store(sessionID)
	if err != nil {
		return StatusView{}, err
	}
	var found *surface.Surface
	for _, item := range st.List() {
		if item.ID == surfaceID {
			cp := item
			found = &cp
			break
		}
	}
	if found == nil {
		return StatusView{}, uierr.New("mod_source_missing", "source card was not found on the canvas")
	}
	if intervalSeconds == 0 {
		intervalSeconds = DefaultIntervalSeconds
	}
	if strings.TrimSpace(title) == "" {
		title = found.Title
		if title == "" {
			title = id
		}
	}
	newMod := Mod{
		ID:              strings.TrimSpace(id),
		Type:            TypeDeclarative,
		Title:           strings.TrimSpace(title),
		Kind:            found.Kind,
		Template:        append(json.RawMessage(nil), found.Payload...),
		Operation:       strings.TrimSpace(operation),
		Arguments:       args,
		DataPath:        strings.TrimSpace(dataPath),
		IntervalSeconds: intervalSeconds,
		Approved:        false,
		Enabled:         false,
		CreatedAt:       time.Now().UTC(),
	}
	if err := newMod.Validate(); err != nil {
		return StatusView{}, err
	}

	s.mgr.mu.Lock()
	if s.mgr.closed {
		s.mgr.mu.Unlock()
		return StatusView{}, uierr.New("closed", "app is closing")
	}
	if _, exists := s.mgr.entries[newMod.ID]; exists {
		s.mgr.mu.Unlock()
		return StatusView{}, uierr.New("mod_exists", fmt.Sprintf("mod %q already exists", newMod.ID))
	}
	if err := s.mgr.store.save(newMod); err != nil {
		s.mgr.mu.Unlock()
		return StatusView{}, err
	}
	entry := &modEntry{mod: newMod}
	s.mgr.order = append(s.mgr.order, newMod.ID)
	s.mgr.entries[newMod.ID] = entry
	view := buildStatusView(entry)
	s.mgr.mu.Unlock()

	s.mgr.emitChange()
	return view, nil
}

// SaveCustomMod creates or updates a sandboxed HTML/CSS/JS custom mod.
// Any new or modified code resets approval and pauses execution until the user
// reviews the diff and calls ApproveAndEnable.
func (s *Service) SaveCustomMod(
	id, title, code, operation string,
	args map[string]any,
	intervalSeconds int,
) (StatusView, error) {
	if intervalSeconds == 0 {
		intervalSeconds = DefaultIntervalSeconds
	}
	cleanID := strings.TrimSpace(id)
	cleanTitle := strings.TrimSpace(title)
	if cleanTitle == "" {
		cleanTitle = cleanID
	}

	s.mgr.mu.Lock()
	if s.mgr.closed {
		s.mgr.mu.Unlock()
		return StatusView{}, uierr.New("closed", "app is closing")
	}
	existing := s.mgr.entries[cleanID]
	var prevCode string
	createdAt := time.Now().UTC()
	if existing != nil {
		if existing.mod.EffectiveType() != TypeCustom {
			s.mgr.mu.Unlock()
			return StatusView{}, uierr.New("mod_exists", fmt.Sprintf("declarative mod %q already exists", cleanID))
		}
		if existing.mod.IsApproved() {
			prevCode = existing.mod.Code
		} else {
			prevCode = existing.mod.PreviousCode
		}
		createdAt = existing.mod.CreatedAt
	}

	updated := Mod{
		ID:              cleanID,
		Type:            TypeCustom,
		Title:           cleanTitle,
		Kind:            surface.KindCustomMod,
		Code:            code,
		PreviousCode:    prevCode,
		Operation:       strings.TrimSpace(operation),
		Arguments:       args,
		IntervalSeconds: intervalSeconds,
		Approved:        false,
		ApprovedHash:    "",
		Enabled:         false,
		CreatedAt:       createdAt,
	}
	if err := updated.Validate(); err != nil {
		s.mgr.mu.Unlock()
		return StatusView{}, err
	}
	if err := s.mgr.store.save(updated); err != nil {
		s.mgr.mu.Unlock()
		return StatusView{}, err
	}
	if existing != nil {
		if existing.cancel != nil {
			existing.cancel()
			existing.cancel = nil
		}
		existing.running = false
		existing.mod = updated
		view := buildStatusView(existing)
		s.mgr.mu.Unlock()
		s.mgr.emitChange()
		return view, nil
	}
	entry := &modEntry{mod: updated}
	s.mgr.order = append(s.mgr.order, cleanID)
	s.mgr.entries[cleanID] = entry
	view := buildStatusView(entry)
	s.mgr.mu.Unlock()

	s.mgr.emitChange()
	return view, nil
}

// ApproveAndEnable records user approval of the mod's operation and interval
// and starts polling onto sessionID immediately.
func (s *Service) ApproveAndEnable(sessionID, modID string) error {
	if strings.TrimSpace(sessionID) == "" {
		return uierr.New("mod_no_session", "open a session before enabling a mod")
	}
	s.mgr.mu.Lock()
	if s.mgr.closed {
		s.mgr.mu.Unlock()
		return uierr.New("closed", "app is closing")
	}
	e := s.mgr.entries[modID]
	if e == nil {
		s.mgr.mu.Unlock()
		return uierr.New("mod_not_found", "mod not found")
	}
	e.mod.Approved = true
	if e.mod.EffectiveType() == TypeCustom {
		e.mod.ApprovedHash = CodeHash(e.mod.Code)
		e.mod.PreviousCode = ""
	}
	e.mod.Enabled = true
	if err := s.mgr.store.save(e.mod); err != nil {
		s.mgr.mu.Unlock()
		return err
	}
	if e.mod.EffectiveType() == TypeCustom && e.mod.Operation == "" {
		// Pure local custom mod without a polling data source: render once immediately.
		e.running = true
		e.sessionID = sessionID
		id := e.mod.ID
		s.mgr.wg.Go(func() {
			s.mgr.pollOnce(context.Background(), id, sessionID)
		})
	} else {
		s.mgr.startLoopLocked(e, sessionID)
	}
	s.mgr.mu.Unlock()

	s.mgr.emitChange()
	return nil
}

// SetEnabled enables or pauses an already-approved mod.
func (s *Service) SetEnabled(sessionID, modID string, enabled bool) error {
	s.mgr.mu.Lock()
	if s.mgr.closed {
		s.mgr.mu.Unlock()
		return uierr.New("closed", "app is closing")
	}
	e := s.mgr.entries[modID]
	if e == nil {
		s.mgr.mu.Unlock()
		return uierr.New("mod_not_found", "mod not found")
	}
	if enabled {
		if !e.mod.IsApproved() {
			s.mgr.mu.Unlock()
			return uierr.New("mod_not_approved", "approve the mod before enabling it")
		}
		if strings.TrimSpace(sessionID) == "" {
			s.mgr.mu.Unlock()
			return uierr.New("mod_no_session", "open a session before enabling a mod")
		}
		e.mod.Enabled = true
		if err := s.mgr.store.save(e.mod); err != nil {
			s.mgr.mu.Unlock()
			return err
		}
		if e.mod.EffectiveType() == TypeCustom && e.mod.Operation == "" {
			e.running = true
			e.sessionID = sessionID
			id := e.mod.ID
			s.mgr.wg.Go(func() {
				s.mgr.pollOnce(context.Background(), id, sessionID)
			})
		} else {
			s.mgr.startLoopLocked(e, sessionID)
		}
	} else {
		if e.cancel != nil {
			e.cancel()
			e.cancel = nil
		}
		e.running = false
		e.mod.Enabled = false
		if err := s.mgr.store.save(e.mod); err != nil {
			s.mgr.mu.Unlock()
			return err
		}
	}
	s.mgr.mu.Unlock()

	s.mgr.emitChange()
	return nil
}

// RefreshNow triggers one immediate poll for an approved mod.
func (s *Service) RefreshNow(sessionID, modID string) error {
	s.mgr.mu.Lock()
	e := s.mgr.entries[modID]
	if e == nil {
		s.mgr.mu.Unlock()
		return uierr.New("mod_not_found", "mod not found")
	}
	if !e.mod.IsApproved() {
		s.mgr.mu.Unlock()
		return uierr.New("mod_not_approved", "approve the mod before refreshing it")
	}
	s.mgr.mu.Unlock()

	go s.mgr.pollOnce(context.Background(), modID, sessionID)
	return nil
}

// Delete stops a mod if running and removes its file from disk.
func (s *Service) Delete(modID string) error {
	s.mgr.mu.Lock()
	e := s.mgr.entries[modID]
	if e == nil {
		s.mgr.mu.Unlock()
		return uierr.New("mod_not_found", "mod not found")
	}
	if e.cancel != nil {
		e.cancel()
		e.cancel = nil
	}
	delete(s.mgr.entries, modID)
	s.mgr.order = slices.DeleteFunc(s.mgr.order, func(x string) bool { return x == modID })
	err := s.mgr.store.remove(modID)
	s.mgr.mu.Unlock()

	s.mgr.emitChange()
	return err
}
