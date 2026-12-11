package desktop

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/tae2089/metamong/internal/canvas"
	"github.com/tae2089/metamong/internal/pirpc"
	"github.com/tae2089/metamong/internal/pisession"
	"github.com/tae2089/metamong/internal/sessionstore"
	"github.com/tae2089/metamong/internal/surface"
	"github.com/tae2089/metamong/internal/toolapi"
	"github.com/tae2089/metamong/internal/uierr"
	"github.com/tae2089/metamong/internal/workdir"
)

const (
	sessionIDBytes = 16
	rpcCallTimeout = 30 * time.Second
)

var savedIDPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)

type managedSession struct {
	id             string
	title          string
	created        time.Time
	status         pisession.Status
	store          *surface.Store
	inputs         *toolapi.Inputs
	proc           *pisession.Session
	done           chan struct{}
	chat           *chatState
	permissions    []PermissionRequest
	sessionFile    string
	provider       string
	modelID        string
	modelName      string
	thinkingLevel  string
	permissionMode string
	contextWindow  int
	usage          *UsageInfo
	warnings       []string
	reopenMu       sync.Mutex
}

// Controller owns all open Pi sessions and bridges them to the desktop UI.
type Controller struct {
	launcher    pisession.AgentLauncher
	emit        Emitter
	dir         string
	sessionDir  string
	saver       Saver
	attachments *AttachmentRoot
	settings    SettingsProvider

	mu       sync.Mutex
	order    []string
	sessions map[string]*managedSession
	closed   bool
}

// NewController constructs a Controller with the given Config.
func NewController(cfg Config) *Controller {
	launcher := cfg.Launcher
	if launcher == nil {
		launcher = pisession.PiCLI{}
	}
	return &Controller{
		launcher:    launcher,
		emit:        cfg.Emitter,
		dir:         cfg.Dir,
		sessionDir:  cfg.SessionDir,
		saver:       cfg.Saver,
		attachments: cfg.Attachments,
		settings:    cfg.Settings,
		sessions:    make(map[string]*managedSession),
	}
}

// Sessions returns the frontend-bound SessionService.
func (c *Controller) Sessions() *SessionService {
	return &SessionService{c: c}
}

// MarshalError formats errors returned by Wails-bound service methods.
func MarshalError(err error) []byte {
	cause := uierr.Cause(err)
	if len(cause) == 0 {
		switch {
		case errors.Is(err, ErrNotificationsUnavailable):
			cause = uierr.CodeCause("notifications_unavailable", nil)
		case errors.Is(err, ErrTooManySessions):
			cause = uierr.CodeCause("too_many_sessions", nil)
		case errors.Is(err, ErrUnknownSession):
			cause = uierr.CodeCause("unknown_session", nil)
		case errors.Is(err, ErrNotRunning):
			cause = uierr.CodeCause("not_running", nil)
		case errors.Is(err, ErrInvalidText):
			cause = uierr.CodeCause("invalid_text", nil)
		case errors.Is(err, surface.ErrInvalidSurface):
			cause = uierr.CodeCause("invalid_surface", nil)
		case errors.Is(err, pisession.ErrAgentNotFound):
			cause = uierr.CodeCause("agent_not_found", nil)
		}
	}
	payload := struct {
		Message string          `json:"message"`
		Cause   json.RawMessage `json:"cause,omitempty"`
	}{
		Message: err.Error(),
		Cause:   cause,
	}
	b, _ := json.Marshal(payload)
	return b
}

// Store implements canvas.Stores and mod.Target.
func (c *Controller) Store(sessionID string) (*surface.Store, error) {
	m, err := c.lookup(sessionID)
	if err != nil {
		return nil, err
	}
	return m.store, nil
}

// RenderSurface renders or updates a surface on sessionID's canvas and emits
// surface:changed. Satisfies mod.Target.
func (c *Controller) RenderSurface(sessionID string, s surface.Surface) (surface.Surface, error) {
	m, err := c.lookup(sessionID)
	if err != nil {
		return surface.Surface{}, err
	}
	renderer := canvas.NewRenderer(sessionID, m.store, &surfaceEmitterAdapter{c: c, sessionID: sessionID})
	stored, _, err := renderer.Render(s)
	return stored, err
}

// RunningStore implements canvas.RunningStores.
func (c *Controller) RunningStore(sessionID string) (*surface.Store, <-chan struct{}, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	m := c.sessions[sessionID]
	if m == nil {
		return nil, nil, fmt.Errorf("%w: %s", ErrUnknownSession, sessionID)
	}
	if m.proc == nil || m.status == pisession.StatusExited {
		return nil, nil, fmt.Errorf("%w: %s", ErrNotRunning, sessionID)
	}
	return m.store, m.done, nil
}

// Restore loads previously saved sessions as exited tabs with their saved
// canvases intact.
func (c *Controller) Restore(records []sessionstore.Record) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, r := range records {
		if !savedIDPattern.MatchString(r.SessionID) {
			continue
		}
		if _, exists := c.sessions[r.SessionID]; exists {
			continue
		}
		st, err := surface.RestoreStore(r.Surfaces)
		if err != nil {
			st = surface.NewStore()
		}
		mode := r.PermissionMode
		if mode == "" {
			mode = "auto"
		}
		thinking := r.ThinkingLevel
		if thinking == "" {
			thinking = r.Effort
		}
		title := r.Title
		if title == "새 세션" {
			title = DefaultTitle
		}
		done := make(chan struct{})
		close(done)
		chat := newChatState()
		if r.SessionFile != "" {
			chat.loadFromSessionFile(r.SessionFile)
		}
		m := &managedSession{
			id:             r.SessionID,
			title:          title,
			created:        r.Created,
			status:         pisession.StatusExited,
			store:          st,
			done:           done,
			chat:           chat,
			sessionFile:    r.SessionFile,
			provider:       r.Provider,
			modelID:        r.Model,
			thinkingLevel:  thinking,
			permissionMode: mode,
			warnings:       []string{},
		}
		c.order = append(c.order, r.SessionID)
		c.sessions[r.SessionID] = m
	}
	return nil
}

// Submit handles a form:submit event from the frontend.
func (c *Controller) Submit(f FormSubmit) error {
	c.mu.Lock()
	m := c.sessions[f.SessionID]
	var inputs *toolapi.Inputs
	if m != nil {
		inputs = m.inputs
	}
	c.mu.Unlock()
	if inputs == nil {
		c.emitEvent(EventFormRejected, FormRejected{SessionID: f.SessionID, SurfaceID: f.SurfaceID, Revision: f.Revision})
		return fmt.Errorf("%w: %s", ErrUnknownSession, f.SessionID)
	}
	if err := inputs.Submit(f.SurfaceID, f.Revision, f.Values); err != nil {
		c.emitEvent(EventFormRejected, FormRejected{SessionID: f.SessionID, SurfaceID: f.SurfaceID, Revision: f.Revision})
		return err
	}
	return nil
}

// Cancel handles a form:cancel event from the frontend.
func (c *Controller) Cancel(f FormCancel) error {
	c.mu.Lock()
	m := c.sessions[f.SessionID]
	var inputs *toolapi.Inputs
	if m != nil {
		inputs = m.inputs
	}
	c.mu.Unlock()
	if inputs == nil {
		c.emitEvent(EventFormRejected, FormRejected(f))
		return fmt.Errorf("%w: %s", ErrUnknownSession, f.SessionID)
	}
	if err := inputs.Cancel(f.SurfaceID, f.Revision); err != nil {
		c.emitEvent(EventFormRejected, FormRejected(f))
		return err
	}
	return nil
}

// Close shuts down all running sessions concurrently.
func (c *Controller) Close(_ context.Context) error {
	c.mu.Lock()
	c.closed = true
	var procs []*pisession.Session
	for _, id := range c.order {
		m := c.sessions[id]
		if m != nil && m.proc != nil {
			procs = append(procs, m.proc)
		}
	}
	c.mu.Unlock()

	var wg sync.WaitGroup
	var errMu sync.Mutex
	var errs []error
	for _, p := range procs {
		wg.Add(1)
		go func(proc *pisession.Session) {
			defer wg.Done()
			if err := proc.Close(); err != nil {
				errMu.Lock()
				errs = append(errs, err)
				errMu.Unlock()
			}
		}(p)
	}
	wg.Wait()
	return errors.Join(errs...)
}

func (c *Controller) emitEvent(name string, payload any) {
	if c.emit != nil {
		c.emit.Emit(name, payload)
	}
}

func (c *Controller) lookup(sessionID string) (*managedSession, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	m := c.sessions[sessionID]
	if m == nil {
		return nil, fmt.Errorf("%w: %s", ErrUnknownSession, sessionID)
	}
	return m, nil
}

func (c *Controller) running(sessionID string) (*managedSession, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	m := c.sessions[sessionID]
	if m == nil {
		return nil, fmt.Errorf("%w: %s", ErrUnknownSession, sessionID)
	}
	if m.proc == nil || m.status == pisession.StatusExited {
		return nil, fmt.Errorf("%w: %s", ErrNotRunning, sessionID)
	}
	return m, nil
}

func (c *Controller) reopenSession(m *managedSession) error {
	m.reopenMu.Lock()
	defer m.reopenMu.Unlock()

	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return ErrClosed
	}
	if c.sessions[m.id] != m {
		c.mu.Unlock()
		return fmt.Errorf("%w: %s", ErrUnknownSession, m.id)
	}
	if m.proc != nil && m.status != pisession.StatusExited {
		c.mu.Unlock()
		return nil
	}
	if c.runningCountLocked() >= MaxSessions {
		c.mu.Unlock()
		return uierr.New("too_many_sessions", fmt.Sprintf("at most %d sessions can run at once", MaxSessions))
	}
	resumeFile := m.sessionFile
	c.mu.Unlock()

	return c.startProcess(context.Background(), m, resumeFile)
}

func (c *Controller) ensureRunning(sessionID string) (*managedSession, error) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil, ErrClosed
	}
	m := c.sessions[sessionID]
	if m == nil {
		c.mu.Unlock()
		return nil, fmt.Errorf("%w: %s", ErrUnknownSession, sessionID)
	}
	if m.proc != nil && m.status != pisession.StatusExited {
		c.mu.Unlock()
		return m, nil
	}
	c.mu.Unlock()

	if err := c.reopenSession(m); err != nil {
		return nil, err
	}
	return c.running(sessionID)
}

func (c *Controller) runningCountLocked() int {
	n := 0
	for _, m := range c.sessions {
		if m.proc != nil && m.status != pisession.StatusExited {
			n++
		}
	}
	return n
}

func (c *Controller) infoLocked(m *managedSession) SessionInfo {
	warnings := m.warnings
	if warnings == nil {
		warnings = []string{}
	}
	var usage *UsageInfo
	if m.usage != nil {
		u := *m.usage
		if m.contextWindow > 0 {
			u.ContextWindow = m.contextWindow
		}
		usage = &u
	}
	return SessionInfo{
		SessionID:      m.id,
		Title:          m.title,
		Status:         m.status,
		Provider:       m.provider,
		ModelID:        m.modelID,
		ModelName:      m.modelName,
		ThinkingLevel:  m.thinkingLevel,
		PermissionMode: m.permissionMode,
		CanFork:        m.sessionFile != "" && len(m.chat.messages) > 0,
		Usage:          usage,
		Warnings:       warnings,
	}
}

func (c *Controller) saveLocked(m *managedSession) {
	if c.saver == nil {
		return
	}
	rec := sessionstore.Record{
		SessionID:      m.id,
		Title:          m.title,
		Created:        m.created,
		SessionFile:    m.sessionFile,
		Provider:       m.provider,
		Model:          m.modelID,
		ThinkingLevel:  m.thinkingLevel,
		PermissionMode: m.permissionMode,
		Surfaces:       m.store.List(),
	}
	if err := c.saver.Save(rec); err != nil {
		slog.Warn("save session", "session_id", m.id, "err", err)
	}
}

func (c *Controller) processEnv() (string, []string) {
	workDir := c.dir
	if c.settings == nil {
		return workDir, nil
	}
	if configuredDir := c.settings.WorkDir(); configuredDir != "" {
		workDir = configuredDir
	}
	return workDir, c.settings.ExtraEnv()
}

func (c *Controller) startProcess(ctx context.Context, m *managedSession, resumeFile string) error {
	workDir, extraEnv := c.processEnv()

	warnings, err := workdir.Prepare(workDir)
	if err != nil {
		return fmt.Errorf("prepare workdir: %w", err)
	}
	if warnings == nil {
		warnings = []string{}
	}

	inputs := toolapi.NewInputs(&inputNotifierAdapter{c: c, sessionID: m.id, store: m.store})
	renderer := canvas.NewRenderer(m.id, m.store, &surfaceEmitterAdapter{c: c, sessionID: m.id})

	modelArg := ""
	if m.provider != "" && m.modelID != "" {
		modelArg = m.provider + "/" + m.modelID
	} else if m.modelID != "" {
		modelArg = m.modelID
	}

	proc, err := pisession.Start(ctx, pisession.Config{
		ID:             m.id,
		Dir:            workDir,
		SessionDir:     c.sessionDir,
		ResumeFile:     resumeFile,
		Model:          modelArg,
		ThinkingLevel:  m.thinkingLevel,
		PermissionMode: m.permissionMode,
		ExtraEnv:       extraEnv,
		Renderer:       renderer,
		Inputs:         inputs,
		Launcher:       c.launcher,
		Sink:           c,
	})
	if err != nil {
		return err
	}

	stCtx, cancel := context.WithTimeout(ctx, rpcCallTimeout)
	defer cancel()
	state, stateErr := proc.GetState(stCtx)
	var history []json.RawMessage
	if stateErr == nil && resumeFile != "" {
		history, _ = proc.GetMessages(stCtx)
	}

	c.mu.Lock()
	m.proc = proc
	m.inputs = inputs
	m.done = make(chan struct{})
	m.status = pisession.StatusIdle
	m.warnings = warnings
	if stateErr == nil {
		if state.SessionFile != "" {
			m.sessionFile = state.SessionFile
		}
		if state.ThinkingLevel != "" {
			m.thinkingLevel = state.ThinkingLevel
		}
		if state.Model != nil {
			m.provider = state.Model.Provider
			m.modelID = state.Model.ID
			m.modelName = state.Model.Name
			m.contextWindow = state.Model.ContextWindow
		}
	}
	if len(history) > 0 {
		m.chat.loadFromRPC(history)
	}
	info := c.infoLocked(m)
	msgs := m.chat.snapshot()
	c.saveLocked(m)
	c.mu.Unlock()

	c.emitEvent(EventSessionChanged, info)
	if len(msgs) > 0 {
		c.emitEvent(EventChatMessages, ChatMessages{SessionID: m.id, Replace: true, Messages: msgs})
	}
	return nil
}

// OnStatus implements pisession.EventSink.
func (c *Controller) OnStatus(sessionID string, status pisession.Status) {
	c.mu.Lock()
	m := c.sessions[sessionID]
	if m == nil {
		c.mu.Unlock()
		return
	}
	m.status = status
	if status == pisession.StatusExited {
		if m.done != nil {
			select {
			case <-m.done:
			default:
				close(m.done)
			}
		}
		m.permissions = nil
	}
	info := c.infoLocked(m)
	c.saveLocked(m)
	c.mu.Unlock()

	c.emitEvent(EventAgentStatus, AgentStatus{SessionID: sessionID, Status: status})
	c.emitEvent(EventSessionChanged, info)
}

// OnEvent implements pisession.EventSink.
func (c *Controller) OnEvent(sessionID string, ev pirpc.Event) {
	c.mu.Lock()
	m := c.sessions[sessionID]
	if m == nil {
		c.mu.Unlock()
		return
	}
	changed, usage := m.chat.applyEvent(ev)
	infoChanged := false
	if usage != nil {
		m.usage = usage
		infoChanged = true
	}
	if ev.Type == "thinking_level_changed" {
		var body struct {
			Level string `json:"level"`
		}
		if json.Unmarshal(ev.Raw, &body) == nil && body.Level != "" {
			m.thinkingLevel = body.Level
			infoChanged = true
		}
	}
	var msgs []ChatMessage
	if changed {
		msgs = m.chat.snapshot()
		if m.title == DefaultTitle {
			for _, msg := range msgs {
				if msg.Role == "user" && strings.TrimSpace(msg.Text) != "" {
					m.title = truncateTitle(msg.Text)
					infoChanged = true
					break
				}
			}
		}
	}
	var info SessionInfo
	if infoChanged {
		info = c.infoLocked(m)
		c.saveLocked(m)
	}
	c.mu.Unlock()

	if changed {
		c.emitEvent(EventChatMessages, ChatMessages{
			SessionID: sessionID,
			Replace:   true,
			Messages:  msgs,
		})
	}
	if infoChanged {
		c.emitEvent(EventSessionChanged, info)
	}
}

// OnExtensionUI implements pisession.EventSink.
func (c *Controller) OnExtensionUI(sessionID string, req pirpc.ExtensionUIRequest) {
	if req.Method != "select" && req.Method != "confirm" && req.Method != "input" && req.Method != "editor" {
		return
	}
	pr := formatPermissionSummary(req)
	c.mu.Lock()
	m := c.sessions[sessionID]
	if m == nil {
		c.mu.Unlock()
		return
	}
	m.permissions = append(m.permissions, pr)
	c.mu.Unlock()

	c.emitEvent(EventPermissionsChanged, sessionID)
}

type inputNotifierAdapter struct {
	c         *Controller
	sessionID string
	store     *surface.Store
}

func (a *inputNotifierAdapter) InputClosed(ic toolapi.InputClosed) {
	a.store.CloseInput(ic.SurfaceID, ic.Revision, surface.InputState(ic.Status))
	a.c.mu.Lock()
	if m := a.c.sessions[a.sessionID]; m != nil {
		a.c.saveLocked(m)
	}
	a.c.mu.Unlock()
	a.c.emitEvent(EventInputClosed, InputClosed{
		SessionID: a.sessionID,
		SurfaceID: ic.SurfaceID,
		Revision:  ic.Revision,
		Status:    ic.Status,
	})
}

type surfaceEmitterAdapter struct {
	c         *Controller
	sessionID string
}

func (a *surfaceEmitterAdapter) Emit(name string, data ...any) bool {
	a.c.mu.Lock()
	if m := a.c.sessions[a.sessionID]; m != nil {
		a.c.saveLocked(m)
	}
	a.c.mu.Unlock()
	if a.c.emit != nil {
		return a.c.emit.Emit(name, data...)
	}
	return false
}

// SessionService is bound to the frontend via Wails.
type SessionService struct {
	c *Controller
}

// New starts a new Pi session with default model settings.
func (s *SessionService) New() (string, error) {
	return s.NewWithModel("", "", "")
}

// NewWithModel starts a new Pi session with an optional provider/model/thinking level.
func (s *SessionService) NewWithModel(provider, modelID, thinkingLevel string) (string, error) {
	provider = strings.TrimSpace(provider)
	modelID = strings.TrimSpace(modelID)
	thinkingLevel = strings.TrimSpace(thinkingLevel)
	permMode := "auto"
	if s.c.settings != nil {
		defProv, defModel, defThinking, defPerm := s.c.settings.Defaults()
		if provider == "" {
			provider = defProv
		}
		if modelID == "" {
			modelID = defModel
		}
		if thinkingLevel == "" {
			thinkingLevel = defThinking
		}
		if defPerm != "" {
			permMode = defPerm
		}
	}

	s.c.mu.Lock()
	if s.c.closed {
		s.c.mu.Unlock()
		return "", ErrClosed
	}
	if s.c.runningCountLocked() >= MaxSessions {
		s.c.mu.Unlock()
		return "", uierr.New("too_many_sessions", fmt.Sprintf("at most %d sessions can run at once", MaxSessions))
	}
	id, err := newSessionID()
	if err != nil {
		s.c.mu.Unlock()
		return "", err
	}
	m := &managedSession{
		id:             id,
		title:          DefaultTitle,
		created:        time.Now().UTC(),
		status:         pisession.StatusIdle,
		store:          surface.NewStore(),
		chat:           newChatState(),
		provider:       provider,
		modelID:        modelID,
		thinkingLevel:  thinkingLevel,
		permissionMode: permMode,
		warnings:       []string{},
	}
	s.c.order = append(s.c.order, id)
	s.c.sessions[id] = m
	s.c.mu.Unlock()

	if err := s.c.startProcess(context.Background(), m, ""); err != nil {
		s.c.mu.Lock()
		delete(s.c.sessions, id)
		s.c.order = slices.DeleteFunc(s.c.order, func(x string) bool { return x == id })
		s.c.mu.Unlock()
		return "", err
	}
	return id, nil
}

// List returns all open sessions in creation order.
func (s *SessionService) List() []SessionInfo {
	s.c.mu.Lock()
	defer s.c.mu.Unlock()
	out := make([]SessionInfo, 0, len(s.c.order))
	for _, id := range s.c.order {
		if m := s.c.sessions[id]; m != nil {
			out = append(out, s.c.infoLocked(m))
		}
	}
	return out
}

// Reopen restarts an exited session using its saved Pi session file.
func (s *SessionService) Reopen(sessionID string) error {
	s.c.mu.Lock()
	if s.c.closed {
		s.c.mu.Unlock()
		return ErrClosed
	}
	m := s.c.sessions[sessionID]
	if m == nil {
		s.c.mu.Unlock()
		return fmt.Errorf("%w: %s", ErrUnknownSession, sessionID)
	}
	if m.status != pisession.StatusExited {
		s.c.mu.Unlock()
		return fmt.Errorf("%w: %s", ErrNotExited, sessionID)
	}
	s.c.mu.Unlock()

	return s.c.reopenSession(m)
}

// Close stops a session and removes its tab and saved file.
func (s *SessionService) Close(sessionID string) error {
	s.c.mu.Lock()
	m := s.c.sessions[sessionID]
	if m == nil {
		s.c.mu.Unlock()
		return fmt.Errorf("%w: %s", ErrUnknownSession, sessionID)
	}
	proc := m.proc
	delete(s.c.sessions, sessionID)
	s.c.order = slices.DeleteFunc(s.c.order, func(x string) bool { return x == sessionID })
	if s.c.saver != nil {
		_ = s.c.saver.Delete(sessionID)
	}
	s.c.mu.Unlock()

	s.c.removeAttachments(sessionID)
	var err error
	if proc != nil {
		err = proc.Close()
	}
	s.c.emitEvent(EventSessionChanged, SessionInfo{
		SessionID: sessionID,
		Status:    StatusClosed,
		Warnings:  []string{},
	})
	return err
}

// Send submits a user prompt to Pi. If the session is exited, it automatically
// reopens using its saved session file first. If Pi is streaming, it queues a follow-up.
func (s *SessionService) Send(sessionID, text string) error {
	if err := validateSendText(text); err != nil {
		return err
	}
	m, err := s.c.ensureRunning(sessionID)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), rpcCallTimeout)
	defer cancel()
	behavior := ""
	if m.proc.Status() == pisession.StatusWorking {
		behavior = "followUp"
	}
	_, err = m.proc.Prompt(ctx, text, nil, behavior)
	return err
}

// Steer injects mid-turn guidance while Pi is streaming.
func (s *SessionService) Steer(sessionID, text string) error {
	if err := validateSendText(text); err != nil {
		return err
	}
	m, err := s.c.running(sessionID)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), rpcCallTimeout)
	defer cancel()
	return m.proc.Steer(ctx, text, nil)
}

// FollowUp queues a message to run after the current turn settles.
func (s *SessionService) FollowUp(sessionID, text string) error {
	if err := validateSendText(text); err != nil {
		return err
	}
	m, err := s.c.running(sessionID)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), rpcCallTimeout)
	defer cancel()
	return m.proc.FollowUp(ctx, text, nil)
}

// RunBash executes a shell command directly via Pi RPC without invoking the LLM,
// and appends the command and its output to the session's chat timeline.
func (s *SessionService) RunBash(sessionID, command string) (pirpc.BashResult, error) {
	cmdText := strings.TrimSpace(command)
	if err := validateSendText(cmdText); err != nil {
		return pirpc.BashResult{}, err
	}
	m, err := s.c.ensureRunning(sessionID)
	if err != nil {
		return pirpc.BashResult{}, err
	}

	now := time.Now().UTC().Format(time.RFC3339)
	s.c.mu.Lock()
	m.chat.messages = append(m.chat.messages, ChatMessage{
		ID:        m.chat.nextID("u"),
		Role:      "user",
		Text:      "! " + cmdText,
		Timestamp: now,
	})
	userSnap := m.chat.snapshot()
	s.c.mu.Unlock()
	s.c.emitEvent(EventChatMessages, ChatMessages{
		SessionID: sessionID,
		Replace:   true,
		Messages:  userSnap,
	})

	start := time.Now()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	res, err := m.proc.Bash(ctx, cmdText)
	durMs := time.Since(start).Milliseconds()
	if err != nil {
		return pirpc.BashResult{}, err
	}

	md := formatBashMarkdown(res.Output, res.ExitCode)

	s.c.mu.Lock()
	m.chat.messages = append(m.chat.messages, ChatMessage{
		ID:         m.chat.nextID("a"),
		Role:       "assistant",
		Text:       md,
		Timestamp:  time.Now().UTC().Format(time.RFC3339),
		DurationMs: max(1, durMs),
		IsError:    res.ExitCode != 0,
		Tools: []ToolCallItem{{
			ID:         m.chat.nextID("sh"),
			Name:       "bash",
			Args:       cmdText,
			Output:     res.Output,
			IsError:    res.ExitCode != 0,
			DurationMs: durMs,
		}},
	})
	doneSnap := m.chat.snapshot()
	s.c.mu.Unlock()
	s.c.emitEvent(EventChatMessages, ChatMessages{
		SessionID: sessionID,
		Replace:   true,
		Messages:  doneSnap,
	})
	return res, nil
}

func formatBashMarkdown(output string, exitCode int) string {
	body := strings.TrimRight(output, "\n")
	var md string
	if body != "" {
		md = "```sh\n" + body + "\n```"
	}
	if exitCode != 0 {
		if md != "" {
			md += "\n\n"
		}
		md += fmt.Sprintf("Exit code: `%d`", exitCode)
	}
	return md
}

// Interrupt cancels the active generation or tool execution.
func (s *SessionService) Interrupt(sessionID string) error {
	m, err := s.c.running(sessionID)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), rpcCallTimeout)
	defer cancel()
	return m.proc.Abort(ctx)
}

// Messages returns the current chat messages for sessionID.
func (s *SessionService) Messages(sessionID string) ([]ChatMessage, error) {
	s.c.mu.Lock()
	defer s.c.mu.Unlock()
	m := s.c.sessions[sessionID]
	if m == nil {
		return nil, fmt.Errorf("%w: %s", ErrUnknownSession, sessionID)
	}
	return m.chat.snapshot(), nil
}

// AvailableModels returns all models available in Pi for sessionID.
func (s *SessionService) AvailableModels(sessionID string) ([]ModelOption, error) {
	m, err := s.c.running(sessionID)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), rpcCallTimeout)
	defer cancel()
	models, err := m.proc.GetAvailableModels(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]ModelOption, 0, len(models))
	for _, mod := range models {
		out = append(out, ModelOption{
			Provider:      mod.Provider,
			ID:            mod.ID,
			Name:          mod.Name,
			Reasoning:     mod.Reasoning,
			ContextWindow: mod.ContextWindow,
		})
	}
	return out, nil
}

// ChangeModel updates the active model and/or thinking level on the running Pi
// session without restarting it.
func (s *SessionService) ChangeModel(sessionID, provider, modelID, thinkingLevel string) error {
	m, err := s.c.running(sessionID)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), rpcCallTimeout)
	defer cancel()

	var updatedModel *pirpc.ModelInfo
	if provider != "" && modelID != "" {
		mod, err := m.proc.SetModel(ctx, provider, modelID)
		if err != nil {
			return err
		}
		updatedModel = &mod
	}
	if thinkingLevel != "" {
		if err := m.proc.SetThinkingLevel(ctx, thinkingLevel); err != nil {
			return err
		}
	}

	s.c.mu.Lock()
	if updatedModel != nil {
		m.provider = updatedModel.Provider
		m.modelID = updatedModel.ID
		m.modelName = updatedModel.Name
		m.contextWindow = updatedModel.ContextWindow
	}
	if thinkingLevel != "" {
		m.thinkingLevel = thinkingLevel
	}
	info := s.c.infoLocked(m)
	s.c.saveLocked(m)
	s.c.mu.Unlock()

	s.c.emitEvent(EventSessionChanged, info)
	return nil
}

// ChangePermissionMode restarts the session with the selected permission mode
// ("auto", "manual", or "plan") while preserving conversation history.
func (s *SessionService) ChangePermissionMode(sessionID, mode string) error {
	switch mode {
	case "auto", "manual", "plan":
	default:
		return uierr.New("invalid_permission_mode", "permission mode must be auto, manual, or plan")
	}
	m, err := s.c.running(sessionID)
	if err != nil {
		return err
	}
	s.c.mu.Lock()
	oldProc := m.proc
	resumeFile := m.sessionFile
	m.permissionMode = mode
	s.c.mu.Unlock()

	if oldProc != nil {
		_ = oldProc.Close()
	}
	return s.c.startProcess(context.Background(), m, resumeFile)
}

// Compact compacts the conversation history via Pi RPC.
func (s *SessionService) Compact(sessionID, instructions string) error {
	m, err := s.c.running(sessionID)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	return m.proc.Compact(ctx, instructions)
}

// Clear resets the conversation in the same tab while preserving the canvas.
func (s *SessionService) Clear(sessionID string) error {
	m, err := s.c.running(sessionID)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), rpcCallTimeout)
	defer cancel()
	if err := m.proc.NewSession(ctx); err != nil {
		return err
	}
	state, _ := m.proc.GetState(ctx)

	s.c.mu.Lock()
	m.chat.clear()
	if state.SessionFile != "" {
		m.sessionFile = state.SessionFile
	}
	info := s.c.infoLocked(m)
	s.c.saveLocked(m)
	s.c.mu.Unlock()

	s.c.emitEvent(EventChatMessages, ChatMessages{SessionID: sessionID, Replace: true, Messages: []ChatMessage{}})
	s.c.emitEvent(EventSessionChanged, info)
	return nil
}

// ForkMessages returns user messages that can be forked from.
func (s *SessionService) ForkMessages(sessionID string) ([]pirpc.ForkMessage, error) {
	m, err := s.c.running(sessionID)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), rpcCallTimeout)
	defer cancel()
	return m.proc.GetForkMessages(ctx)
}

// Fork forks the session at entryID and reloads messages.
func (s *SessionService) Fork(sessionID, entryID string) (string, error) {
	m, err := s.c.running(sessionID)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), rpcCallTimeout)
	defer cancel()
	text, err := m.proc.Fork(ctx, entryID)
	if err != nil {
		return "", err
	}
	history, _ := m.proc.GetMessages(ctx)
	state, _ := m.proc.GetState(ctx)

	s.c.mu.Lock()
	m.chat.loadFromRPC(history)
	if state.SessionFile != "" {
		m.sessionFile = state.SessionFile
	}
	msgs := m.chat.snapshot()
	info := s.c.infoLocked(m)
	s.c.saveLocked(m)
	s.c.mu.Unlock()

	s.c.emitEvent(EventChatMessages, ChatMessages{SessionID: sessionID, Replace: true, Messages: msgs})
	s.c.emitEvent(EventSessionChanged, info)
	return text, nil
}

// CommandCatalog returns slash commands and skills discovered by Pi.
func (s *SessionService) CommandCatalog(sessionID string) ([]ComposerCommand, error) {
	m, err := s.c.running(sessionID)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), rpcCallTimeout)
	defer cancel()
	cmds, err := m.proc.GetCommands(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]ComposerCommand, 0, len(cmds))
	for _, cmd := range cmds {
		out = append(out, ComposerCommand{
			Name:        cmd.Name,
			Kind:        cmd.Source,
			Description: cmd.Description,
		})
	}
	return out, nil
}

// Permissions returns pending permission / extension UI requests for sessionID.
func (s *SessionService) Permissions(sessionID string) ([]PermissionRequest, error) {
	s.c.mu.Lock()
	defer s.c.mu.Unlock()
	m := s.c.sessions[sessionID]
	if m == nil {
		return nil, fmt.Errorf("%w: %s", ErrUnknownSession, sessionID)
	}
	out := make([]PermissionRequest, len(m.permissions))
	copy(out, m.permissions)
	return out, nil
}

// ResolvePermission answers a pending permission / extension UI request.
func (s *SessionService) ResolvePermission(sessionID, requestID, decision, reason string) error {
	s.c.mu.Lock()
	m := s.c.sessions[sessionID]
	if m == nil {
		s.c.mu.Unlock()
		return fmt.Errorf("%w: %s", ErrUnknownSession, sessionID)
	}
	if m.proc == nil || m.status == pisession.StatusExited {
		s.c.mu.Unlock()
		return fmt.Errorf("%w: %s", ErrNotRunning, sessionID)
	}
	idx := slices.IndexFunc(m.permissions, func(p PermissionRequest) bool { return p.ID == requestID })
	if idx < 0 {
		s.c.mu.Unlock()
		return uierr.New("unknown_permission", "permission request is no longer pending")
	}
	req := m.permissions[idx]
	m.permissions = slices.Delete(m.permissions, idx, idx+1)
	proc := m.proc
	s.c.mu.Unlock()

	var resp pirpc.ExtensionUIResponse
	resp.ID = requestID
	switch req.Method {
	case "confirm":
		b := decision == "allow" || decision == "allow_session" || decision == "true"
		resp.Confirmed = &b
	default:
		switch {
		case decision == "cancel":
			resp.Cancelled = true
		case decision == "deny" && reason != "":
			resp.Value = "deny:" + reason
		default:
			resp.Value = decision
		}
	}
	if err := proc.RespondUI(resp); err != nil {
		return err
	}
	s.c.emitEvent(EventPermissionsChanged, sessionID)
	return nil
}

// DeleteCanvasCard removes one confirmed card from the session's canvas.
func (s *SessionService) DeleteCanvasCard(sessionID string, card SurfaceRef) error {
	s.c.mu.Lock()
	defer s.c.mu.Unlock()
	m := s.c.sessions[sessionID]
	if m == nil {
		return fmt.Errorf("%w: %s", ErrUnknownSession, sessionID)
	}
	if err := m.store.DeleteCard(surface.Reference{ID: card.ID, Revision: card.Revision}); err != nil {
		return err
	}
	s.c.saveLocked(m)
	return nil
}

// DeleteCanvasPage removes all confirmed cards on page.
func (s *SessionService) DeleteCanvasPage(sessionID, page string, cards []SurfaceRef) error {
	s.c.mu.Lock()
	defer s.c.mu.Unlock()
	m := s.c.sessions[sessionID]
	if m == nil {
		return fmt.Errorf("%w: %s", ErrUnknownSession, sessionID)
	}
	refs := make([]surface.Reference, len(cards))
	for i, c := range cards {
		refs[i] = surface.Reference{ID: c.ID, Revision: c.Revision}
	}
	if err := m.store.DeletePage(page, refs); err != nil {
		return err
	}
	s.c.saveLocked(m)
	return nil
}

// DeleteCanvasPanel removes one confirmed panel surface.
func (s *SessionService) DeleteCanvasPanel(sessionID string, panel SurfaceRef) error {
	s.c.mu.Lock()
	defer s.c.mu.Unlock()
	m := s.c.sessions[sessionID]
	if m == nil {
		return fmt.Errorf("%w: %s", ErrUnknownSession, sessionID)
	}
	if err := m.store.DeletePanel(surface.Reference{ID: panel.ID, Revision: panel.Revision}); err != nil {
		return err
	}
	s.c.saveLocked(m)
	return nil
}

// UndoCanvasDelete restores the most recent deleted card(s) or panel.
func (s *SessionService) UndoCanvasDelete(sessionID string) ([]surface.Surface, error) {
	s.c.mu.Lock()
	defer s.c.mu.Unlock()
	m := s.c.sessions[sessionID]
	if m == nil {
		return nil, fmt.Errorf("%w: %s", ErrUnknownSession, sessionID)
	}
	restored, err := m.store.UndoDelete()
	if err != nil {
		return nil, err
	}
	s.c.saveLocked(m)
	return restored, nil
}

// UpdateSurfacePayload replaces the payload of a user-editable surface and
// persists the updated session state.
func (s *SessionService) UpdateSurfacePayload(sessionID, surfaceID string, payload json.RawMessage) (surface.Surface, error) {
	if len(payload) > 2<<20 {
		return surface.Surface{}, fmt.Errorf("%w: payload exceeds 2 MiB", surface.ErrInvalidSurface)
	}
	s.c.mu.Lock()
	defer s.c.mu.Unlock()
	m := s.c.sessions[sessionID]
	if m == nil {
		return surface.Surface{}, fmt.Errorf("%w: %s", ErrUnknownSession, sessionID)
	}
	updated, err := m.store.UpdatePayload(surfaceID, payload)
	if err != nil {
		return surface.Surface{}, err
	}
	s.c.saveLocked(m)
	return updated, nil
}

const (
	maxUserSurfacePayloadBytes = 2 << 20
	maxSessionSurfaces         = 100
	maxSessionSurfaceBytes     = 16 << 20
)

// UpsertCanvasSurface creates or updates a user-authored card on the session's
// canvas, persists the session state, and notifies the frontend.
func (s *SessionService) UpsertCanvasSurface(sessionID string, input UserSurfaceInput) (surface.Surface, error) {
	item, err := toUserSurface(input)
	if err != nil {
		return surface.Surface{}, err
	}
	s.c.mu.Lock()
	m := s.c.sessions[sessionID]
	if m == nil {
		s.c.mu.Unlock()
		return surface.Surface{}, fmt.Errorf("%w: %s", ErrUnknownSession, sessionID)
	}
	if err := checkSessionSurfaceLimits(m.store, []surface.Surface{item}); err != nil {
		s.c.mu.Unlock()
		return surface.Surface{}, err
	}
	stored, _, err := m.store.Upsert(item)
	if err != nil {
		s.c.mu.Unlock()
		return surface.Surface{}, fmt.Errorf("upsert surface: %w", err)
	}
	s.c.saveLocked(m)
	s.c.mu.Unlock()
	s.c.emitEvent(canvas.EventSurfaceChanged, canvas.SurfaceChanged{
		SessionID: sessionID,
		Surface:   stored,
	})
	return stored, nil
}

// RestoreCanvasSnapshot upserts a batch of surfaces from a user-saved snapshot
// into the session's canvas, persists the session, and emits surface updates.
func (s *SessionService) RestoreCanvasSnapshot(sessionID string, inputs []UserSurfaceInput) ([]surface.Surface, error) {
	if len(inputs) == 0 {
		return nil, fmt.Errorf("%w: snapshot has no surfaces", surface.ErrInvalidSurface)
	}
	if len(inputs) > maxSessionSurfaces {
		return nil, fmt.Errorf("%w: snapshot exceeds %d surfaces", surface.ErrInvalidSurface, maxSessionSurfaces)
	}
	items := make([]surface.Surface, len(inputs))
	for i, input := range inputs {
		item, err := toUserSurface(input)
		if err != nil {
			return nil, fmt.Errorf("surface %d: %w", i, err)
		}
		items[i] = item
	}
	s.c.mu.Lock()
	m := s.c.sessions[sessionID]
	if m == nil {
		s.c.mu.Unlock()
		return nil, fmt.Errorf("%w: %s", ErrUnknownSession, sessionID)
	}
	if err := checkSessionSurfaceLimits(m.store, items); err != nil {
		s.c.mu.Unlock()
		return nil, err
	}
	stored := make([]surface.Surface, 0, len(items))
	for i, item := range items {
		up, _, err := m.store.Upsert(item)
		if err != nil {
			s.c.mu.Unlock()
			return nil, fmt.Errorf("surface %d: upsert surface: %w", i, err)
		}
		stored = append(stored, up)
	}
	s.c.saveLocked(m)
	s.c.mu.Unlock()
	for _, item := range stored {
		s.c.emitEvent(canvas.EventSurfaceChanged, canvas.SurfaceChanged{
			SessionID: sessionID,
			Surface:   item,
		})
	}
	return stored, nil
}

func toUserSurface(input UserSurfaceInput) (surface.Surface, error) {
	if input.Kind == surface.KindCustomMod {
		return surface.Surface{}, fmt.Errorf("%w: custom-mod surfaces cannot be created directly", surface.ErrInvalidSurface)
	}
	if len(input.Payload) > maxUserSurfacePayloadBytes {
		return surface.Surface{}, fmt.Errorf("%w: payload exceeds 2 MiB", surface.ErrInvalidSurface)
	}
	if input.Kind == surface.KindA2UI {
		var parsed any
		if err := json.Unmarshal(input.Payload, &parsed); err == nil && containsMetamongAPI(parsed) {
			return surface.Surface{}, fmt.Errorf("%w: user-authored a2ui surfaces cannot declare metamong_api actions", surface.ErrInvalidSurface)
		}
	}
	return surface.Surface{
		ID:      input.ID,
		Kind:    input.Kind,
		Title:   input.Title,
		Page:    input.Page,
		Display: input.Display,
		Layout:  input.Layout,
		Payload: input.Payload,
	}, nil
}

func containsMetamongAPI(v any) bool {
	switch x := v.(type) {
	case string:
		return x == "metamong_api"
	case []any:
		return slices.ContainsFunc(x, containsMetamongAPI)
	case map[string]any:
		for k, val := range x {
			if k == "metamong_api" || containsMetamongAPI(val) {
				return true
			}
		}
	}
	return false
}

func checkSessionSurfaceLimits(st *surface.Store, incoming []surface.Surface) error {
	existing := st.List()
	byID := make(map[string]surface.Surface, len(existing))
	totalBytes := 0
	for _, cur := range existing {
		byID[cur.ID] = cur
		totalBytes += len(cur.Payload)
	}
	for _, item := range incoming {
		if prev, ok := byID[item.ID]; ok {
			if prev.Input == surface.InputWaiting {
				return fmt.Errorf("%w: cannot overwrite waiting form %q", surface.ErrInvalidSurface, item.ID)
			}
			if prev.Kind == surface.KindCustomMod {
				return fmt.Errorf("%w: cannot overwrite custom-mod surface %q", surface.ErrInvalidSurface, item.ID)
			}
			totalBytes -= len(prev.Payload)
		}
		byID[item.ID] = item
		totalBytes += len(item.Payload)
	}
	if len(byID) > maxSessionSurfaces {
		return fmt.Errorf("%w: session exceeds %d surfaces", surface.ErrInvalidSurface, maxSessionSurfaces)
	}
	if totalBytes > maxSessionSurfaceBytes {
		return fmt.Errorf("%w: session surface payloads exceed 16 MiB", surface.ErrInvalidSurface)
	}
	return nil
}

func validateSendText(text string) error {
	if strings.TrimSpace(text) == "" {
		return fmt.Errorf("%w: empty text", ErrInvalidText)
	}
	if len(text) > MaxSendBytes {
		return fmt.Errorf("%w: exceeds %d bytes", ErrInvalidText, MaxSendBytes)
	}
	if !utf8.ValidString(text) {
		return fmt.Errorf("%w: invalid utf-8", ErrInvalidText)
	}
	return nil
}

func newSessionID() (string, error) {
	var b [sessionIDBytes]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(b[:]), nil
}

func truncateTitle(s string) string {
	s = strings.TrimSpace(strings.ReplaceAll(s, "\n", " "))
	r := []rune(s)
	if len(r) <= TitleRunes {
		return s
	}
	return string(r[:TitleRunes])
}
