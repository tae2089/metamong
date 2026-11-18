// Package desktop joins agent sessions to the desktop app (spec §4.5, §4.7).
//
// It does not import Wails. main passes the Wails event manager in as an
// Emitter, binds SessionService and TerminalService, and calls the
// Controller from app lifecycle hooks and frontend event listeners. No bound
// method takes a path, a command line argument, or an environment variable
// from the WebView (spec §6).
package desktop

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/doodlincorp/metamong/internal/canvas"
	"github.com/doodlincorp/metamong/internal/mcpserver"
	"github.com/doodlincorp/metamong/internal/session"
	"github.com/doodlincorp/metamong/internal/sessionstore"
	"github.com/doodlincorp/metamong/internal/surface"
	"github.com/doodlincorp/metamong/internal/transcript"
	"github.com/doodlincorp/metamong/internal/workdir"
)

// Event names (spec §4.5).
const (
	// EventTerminalOutput carries TerminalOutput to the frontend.
	EventTerminalOutput = "terminal:output"
	// EventAgentStatus carries AgentStatus to the frontend.
	EventAgentStatus = "agent:status"
	// EventInputClosed carries InputClosed to the frontend.
	EventInputClosed = "input:closed"
	// EventChatMessages carries ChatMessages to the frontend.
	EventChatMessages = "chat:messages"
	// EventSessionChanged carries SessionInfo to the frontend.
	EventSessionChanged = "session:changed"
	// EventFormSubmit carries FormSubmit from the frontend.
	EventFormSubmit = "form:submit"
	// EventFormCancel carries FormCancel from the frontend.
	EventFormCancel = "form:cancel"
	// EventFormRejected carries FormRejected to the frontend.
	EventFormRejected = "form:rejected"
)

// Session statuses that only the desktop reports, next to the agent
// statuses of spec §4.4.
const (
	// StatusIdle is the status after the agent starts and before its first
	// status report.
	StatusIdle session.Status = "idle"
	// StatusClosed is the last status of a session the user or the app
	// closed. The session is gone after it.
	StatusClosed session.Status = "closed"
)

const (
	// MaxSessions is how many sessions may run at once (spec §4.7).
	MaxSessions = 8
	// MaxSendBytes is the largest text Send accepts (spec §4.5).
	MaxSendBytes = 64 << 10
	// TitleRunes is how many characters of the first user message make the
	// tab title (spec §4.7).
	TitleRunes = 40
	// DefaultTitle is the tab title before the first user message.
	DefaultTitle = "새 세션"
)

var (
	// ErrUnknownSession means no open session has the given session_id.
	ErrUnknownSession = errors.New("unknown session")
	// ErrNotRunning means the session's agent is starting or has exited.
	ErrNotRunning = errors.New("session not running")
	// ErrNotExited means Reopen was called for a session that has not
	// exited.
	ErrNotExited = errors.New("session has not exited")
	// ErrTooManySessions means MaxSessions sessions already run.
	ErrTooManySessions = errors.New("too many running sessions")
	// ErrClosed means Close was called, so no session can start.
	ErrClosed = errors.New("desktop controller closed")
	// ErrInvalidSize means a terminal size is outside 1-65535.
	ErrInvalidSize = errors.New("invalid terminal size")
	// ErrInvalidText means Send got text it cannot send (spec §4.6).
	ErrInvalidText = errors.New("invalid text")
	// ErrRestore means a saved session cannot be restored (spec §4.8).
	ErrRestore = errors.New("cannot restore session")
)

const (
	sessionIDBytes = 16
	// sessionCloseTimeout bounds closing one session. It covers the agent
	// kill timeout plus server shutdown.
	sessionCloseTimeout = 15 * time.Second
	// abandonedCloseTimeout bounds stopping a session that finished starting
	// after its tab or the controller was closed.
	abandonedCloseTimeout = 10 * time.Second
)

// Bracketed paste markers. Send wraps text in them so the agent reads it as
// one paste, not as typed keys (spec §4.6).
const (
	pasteStart = "\x1b[200~"
	pasteEnd   = "\x1b[201~"
)

var uuidPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// Emitter sends an event to the frontend. The Wails event manager satisfies
// it.
type Emitter interface {
	Emit(name string, data ...any) bool
}

// TerminalOutput is the terminal:output payload.
type TerminalOutput struct {
	SessionID string `json:"session_id"`
	// Data is the PTY output in standard base64.
	Data string `json:"data"`
}

// AgentStatus is the agent:status payload.
type AgentStatus struct {
	SessionID string         `json:"session_id"`
	Status    session.Status `json:"status"`
}

// InputClosed is the input:closed payload.
type InputClosed struct {
	SessionID string                `json:"session_id"`
	SurfaceID string                `json:"surface_id"`
	Revision  uint64                `json:"revision"`
	Status    mcpserver.InputStatus `json:"status"`
}

// ChatMessages is the chat:messages payload.
type ChatMessages struct {
	SessionID string `json:"session_id"`
	// Replace means Messages replace the whole conversation view.
	Replace  bool                 `json:"replace"`
	Messages []transcript.Message `json:"messages"`
}

// SessionInfo is the session:changed payload and one SessionService.List
// entry.
type SessionInfo struct {
	SessionID string         `json:"session_id"`
	Title     string         `json:"title"`
	Status    session.Status `json:"status"`
	// Warnings are the settings files found in the working directory when
	// the session last started (spec §4.2). They are never nil.
	Warnings []string `json:"warnings"`
}

// FormSubmit is the form:submit payload.
type FormSubmit struct {
	SessionID string         `json:"session_id"`
	SurfaceID string         `json:"surface_id"`
	Revision  uint64         `json:"revision"`
	Values    map[string]any `json:"values"`
}

// FormCancel is the form:cancel payload.
type FormCancel struct {
	SessionID string `json:"session_id"`
	SurfaceID string `json:"surface_id"`
	Revision  uint64 `json:"revision"`
}

// FormRejected is the form:rejected payload. It names a form:submit or
// form:cancel that ended no request, so the frontend can unlock the form.
type FormRejected struct {
	SessionID string `json:"session_id"`
	SurfaceID string `json:"surface_id"`
	Revision  uint64 `json:"revision"`
}

// Config holds what NewController needs.
type Config struct {
	Launcher session.AgentLauncher
	Emitter  Emitter
	// Dir is the agent's working directory. Each start prepares it with
	// workdir.Prepare.
	Dir string
	// Saver keeps sessions across app restarts (spec §4.8). Nil saves
	// nothing.
	Saver Saver
}

// Saver writes and removes saved sessions. *sessionstore.Dir is one.
type Saver interface {
	Save(r sessionstore.Record) error
	Delete(sessionID string) error
}

// Controller owns the app's sessions. It is not bound to the frontend.
type Controller struct {
	launcher session.AgentLauncher
	emit     Emitter
	dir      string
	saver    Saver
	term     *TerminalService
	sessions *SessionService

	// wg tracks transcript followers, exit watchers, agent starts, and
	// single-session closes. Add to it only with mu held and closed false,
	// so no Add races Close's wait.
	wg sync.WaitGroup

	// emitMu orders session:changed events so the last event of a session
	// carries its last state. Lock it before mu.
	emitMu sync.Mutex

	// saveMu orders writes of session files, so the last write of a session
	// carries its last state and no write follows its delete. Lock it before
	// mu.
	saveMu sync.Mutex

	mu     sync.Mutex
	closed bool
	tabs   map[string]*tab
	seq    int
	// abandoned counts starts of tabs closed while starting. They still
	// count toward MaxSessions until the start ends.
	abandoned int
}

// tab is one session as the frontend sees it. Its id, store, and follower
// stay the same across Reopen. Fields below mu are guarded by Controller.mu.
type tab struct {
	id       string
	seq      int
	store    *surface.Store
	renderer *canvas.Renderer
	follower *transcript.Follower
	stop     context.CancelFunc
	// done is closed when the tab is closed. Whoever closed it then owns
	// closing its session.
	done <-chan struct{}

	// resizeMu orders terminal size changes so the last stored size is the
	// last one applied. Lock it before Controller.mu.
	resizeMu sync.Mutex

	created        time.Time
	title          string
	titled         bool
	status         session.Status
	warnings       []string
	lastTranscript string
	// saveQueued is true while a background save of t waits to read its
	// state, so a burst of changes writes the file once.
	saveQueued bool
	// messages is the conversation view built from the batches sent so far
	// (spec §4.6), so a view that mounts late can load it.
	messages []transcript.Message
	// gen counts agent starts. Sinks of an older start are ignored.
	gen    int
	sess   *session.Session
	inputs *mcpserver.Inputs
	// starting means an agent start runs. Reopen waits until it ends.
	starting bool
	// abandoned means the tab closed while starting and counts in
	// Controller.abandoned.
	abandoned bool
	// live means the agent is starting or running. Live tabs count toward
	// MaxSessions.
	live bool
	// cols and rows are the last size the frontend asked for. Zero means
	// none yet.
	cols, rows uint16
	// closed means the tab is gone. closedSent means session:changed with
	// StatusClosed was sent.
	closed, closedSent bool
}

// NewController returns a Controller that starts agents with cfg.Launcher in
// cfg.Dir and sends events through cfg.Emitter.
func NewController(cfg Config) *Controller {
	c := &Controller{launcher: cfg.Launcher, emit: cfg.Emitter, dir: cfg.Dir, saver: cfg.Saver, tabs: map[string]*tab{}}
	c.term = &TerminalService{c: c}
	c.sessions = &SessionService{c: c}
	return c
}

// Terminal returns the service to bind for terminal input.
func (c *Controller) Terminal() *TerminalService { return c.term }

// Sessions returns the service to bind for session control.
func (c *Controller) Sessions() *SessionService { return c.sessions }

// Store returns the surface store of a session. It satisfies canvas.Stores.
func (c *Controller) Store(sessionID string) (*surface.Store, error) {
	t, err := c.lookup(sessionID)
	if err != nil {
		return nil, err
	}
	return t.store, nil
}

// Submit ends the pending request_input call for the form as submitted.
// When it ends no request, it sends form:rejected and returns the error.
func (c *Controller) Submit(f FormSubmit) error {
	err := c.submit(f)
	if err != nil {
		c.reject(f.SessionID, f.SurfaceID, f.Revision)
	}
	return err
}

func (c *Controller) submit(f FormSubmit) error {
	in, err := c.inputs(f.SessionID)
	if err != nil {
		return err
	}
	return in.Submit(f.SurfaceID, f.Revision, f.Values)
}

// Cancel ends the pending request_input call for the form as cancelled.
// When it ends no request, it sends form:rejected and returns the error.
func (c *Controller) Cancel(f FormCancel) error {
	err := c.cancel(f)
	if err != nil {
		c.reject(f.SessionID, f.SurfaceID, f.Revision)
	}
	return err
}

func (c *Controller) cancel(f FormCancel) error {
	in, err := c.inputs(f.SessionID)
	if err != nil {
		return err
	}
	return in.Cancel(f.SurfaceID, f.Revision)
}

// reject tells the frontend that a form action ended no request.
func (c *Controller) reject(sessionID, surfaceID string, revision uint64) {
	c.emit.Emit(EventFormRejected, FormRejected{SessionID: sessionID, SurfaceID: surfaceID, Revision: revision})
}

func (c *Controller) inputs(sessionID string) (*mcpserver.Inputs, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	t, ok := c.tabs[sessionID]
	switch {
	case !ok:
		return nil, c.missing(sessionID)
	case t.inputs == nil:
		return nil, fmt.Errorf("%w: %q", ErrNotRunning, sessionID)
	}
	return t.inputs, nil
}

// missing is the error for a session_id with no tab. Close removes every tab,
// so after Close it is ErrClosed (spec §4.7). c.mu held.
func (c *Controller) missing(sessionID string) error {
	if c.closed {
		return ErrClosed
	}
	return fmt.Errorf("%w: %q", ErrUnknownSession, sessionID)
}

func (c *Controller) lookup(sessionID string) (*tab, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	t, ok := c.tabs[sessionID]
	if !ok {
		return nil, c.missing(sessionID)
	}
	return t, nil
}

// Close stops every session (spec §4.3, §4.7) and keeps any later New from
// running. It closes running sessions in parallel, then waits for running
// starts, single-session closes, and session goroutines. A start that ends
// after Close stops its own session, even when ctx ended first.
func (c *Controller) Close(ctx context.Context) error {
	c.mu.Lock()
	c.closed = true
	tabs := make([]*tab, 0, len(c.tabs))
	sessions := make(map[*tab]*session.Session, len(c.tabs))
	for _, t := range c.tabs {
		t.closed = true
		tabs = append(tabs, t)
		if t.sess != nil {
			sessions[t] = t.sess
		}
	}
	clear(c.tabs)
	c.mu.Unlock()

	for _, t := range tabs {
		t.stop()
		c.publish(t)
	}

	var (
		errMu sync.Mutex
		errs  []error
		wg    sync.WaitGroup
	)
	for t, sess := range sessions {
		wg.Go(func() {
			if err := sess.Close(ctx); err != nil {
				errMu.Lock()
				errs = append(errs, fmt.Errorf("close session %s: %w", t.id, err))
				errMu.Unlock()
			}
		})
	}
	// Session.Close lets a second caller wait for the first one, past its own
	// ctx. A watch or a single-session close may be that first caller, so the
	// wait here is bounded by ctx too. On timeout errs is not read, because
	// the close goroutines may still append to it.
	if err := waitGroup(ctx, &wg); err != nil {
		return err
	}
	return errors.Join(append(errs, waitGroup(ctx, &c.wg))...)
}

// waitGroup waits for wg or for ctx to end. When ctx ends first, the
// goroutine that waits for wg stays until wg is done. That is safe because
// every goroutine in wg ends within its own close timeout.
func waitGroup(ctx context.Context, wg *sync.WaitGroup) error {
	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return fmt.Errorf("wait for session goroutines: %w", ctx.Err())
	}
}

// newSession prepares the working directory, adds a tab, and starts its
// agent.
func (c *Controller) newSession() (string, error) {
	warnings, err := workdir.Prepare(c.dir)
	if err != nil {
		return "", fmt.Errorf("prepare agent working directory: %w", err)
	}
	id, err := randomHex(sessionIDBytes)
	if err != nil {
		return "", fmt.Errorf("create session id: %w", err)
	}

	c.mu.Lock()
	switch {
	case c.closed:
		c.mu.Unlock()
		return "", ErrClosed
	case c.liveCount() >= MaxSessions:
		c.mu.Unlock()
		return "", fmt.Errorf("%w: %d running", ErrTooManySessions, MaxSessions)
	}
	t := c.addTab(id, surface.NewStore(), warnings)
	t.created = time.Now()
	start := c.beginStart(t)
	c.mu.Unlock()

	c.save(t)
	c.publish(t)
	if err := c.start(t, start); err != nil {
		c.remove(t)
		return "", err
	}
	return id, nil
}

// addTab creates a tab that shows store and starts its transcript
// follower. Call it with c.mu held and c.closed false.
func (c *Controller) addTab(id string, store *surface.Store, warnings []string) *tab {
	ctx, stop := context.WithCancel(context.Background())
	c.seq++
	t := &tab{
		id:       id,
		seq:      c.seq,
		store:    store,
		renderer: canvas.NewRenderer(id, store, c.emit),
		stop:     stop,
		done:     ctx.Done(),
		title:    DefaultTitle,
		warnings: warnings,
		live:     true,
	}
	t.follower = transcript.NewFollower(transcript.PollInterval, func(b transcript.Batch) { c.chat(t, b) })
	c.tabs[id] = t
	c.wg.Go(func() { t.follower.Run(ctx) })
	return t
}

// startPlan is what one agent start needs, taken under c.mu.
type startPlan struct {
	gen        int
	resume     string
	cols, rows uint16
}

// beginStart marks t as starting and adds the start to c.wg. Call it with
// c.mu held and c.closed false. The caller must run c.start next.
func (c *Controller) beginStart(t *tab) startPlan {
	t.gen++
	t.status = StatusIdle
	t.starting = true
	c.wg.Add(1)
	return startPlan{gen: t.gen, resume: resumeID(t.lastTranscript), cols: t.cols, rows: t.rows}
}

// liveCount returns how many tabs are starting or running. Call it with
// c.mu held.
func (c *Controller) liveCount() int {
	n := c.abandoned
	for _, t := range c.tabs {
		if t.live {
			n++
		}
	}
	return n
}

// start runs the agent for t and attaches it. On failure t has no session.
// It ends the c.wg entry that beginStart added.
func (c *Controller) start(t *tab, p startPlan) error {
	defer c.wg.Done()
	defer func() {
		c.mu.Lock()
		t.starting = false
		if t.abandoned {
			t.abandoned = false
			c.abandoned--
		}
		c.mu.Unlock()
	}()
	s := sinks{c: c, t: t, gen: p.gen}
	inputs := mcpserver.NewInputs(s)
	sess, err := session.Start(session.Config{
		Launcher:   c.launcher,
		Renderer:   s,
		Inputs:     inputs,
		Output:     s,
		Status:     s,
		Transcript: s,
		Dir:        c.dir,
		Resume:     p.resume,
		Cols:       p.cols,
		Rows:       p.rows,
	})
	if err != nil {
		return fmt.Errorf("start agent session: %w", err)
	}
	return c.attach(t, sess, inputs, p)
}

// attach makes sess the session of t, applies any size the frontend asked
// for while it started, and watches for the agent to exit. If t or the
// controller was closed meanwhile, it stops sess, because Close may have
// stopped waiting.
func (c *Controller) attach(t *tab, sess *session.Session, inputs *mcpserver.Inputs, p startPlan) error {
	t.resizeMu.Lock()
	c.mu.Lock()
	if c.closed || t.closed {
		closedErr := ErrClosed
		if !c.closed {
			closedErr = fmt.Errorf("%w: %q closed while starting", ErrUnknownSession, t.id)
		}
		c.mu.Unlock()
		t.resizeMu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), abandonedCloseTimeout)
		defer cancel()
		if err := sess.Close(ctx); err != nil {
			return fmt.Errorf("%w: close agent session: %w", closedErr, err)
		}
		return closedErr
	}
	t.sess, t.inputs = sess, inputs
	lateCols, lateRows := t.cols, t.rows
	c.wg.Go(func() { c.watch(t, sess) })
	c.mu.Unlock()
	defer t.resizeMu.Unlock()

	if lateCols == p.cols && lateRows == p.rows {
		return nil
	}
	// Best effort (spec §4.2): the session is already usable, so a failed
	// late size is not a start failure. The PTY keeps its first size until the
	// frontend's next Resize.
	if err := sess.Resize(lateCols, lateRows); err != nil {
		slog.Warn("apply terminal size", "session_id", t.id, "cols", lateCols, "rows", lateRows, "err", err)
	}
	return nil
}

// watch runs the cleanup of spec §4.3 when the agent exits by itself. The
// tab stays, so the user can reopen or close it. When the tab closes first,
// the closer owns the session, so watch ends even if the agent never exits.
func (c *Controller) watch(t *tab, sess *session.Session) {
	select {
	case <-sess.Exited():
	case <-t.done:
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), sessionCloseTimeout)
	defer cancel()
	if err := sess.Close(ctx); err != nil {
		slog.Error("clean up exited session", "session_id", t.id, "err", err)
	}
}

// remove drops t after a failed New and reports it closed.
func (c *Controller) remove(t *tab) {
	c.mu.Lock()
	t.closed = true
	if c.tabs[t.id] == t {
		delete(c.tabs, t.id)
	}
	c.mu.Unlock()
	t.stop()
	c.forget(t)
	c.publish(t)
}

// reopen starts a new agent for an exited tab (spec §4.7).
func (c *Controller) reopen(sessionID string) error {
	if _, err := c.lookup(sessionID); err != nil {
		return err
	}
	warnings, err := workdir.Prepare(c.dir)
	if err != nil {
		return fmt.Errorf("prepare agent working directory: %w", err)
	}

	c.mu.Lock()
	t, ok := c.tabs[sessionID]
	switch {
	case c.closed:
		c.mu.Unlock()
		return ErrClosed
	case !ok:
		c.mu.Unlock()
		return fmt.Errorf("%w: %q", ErrUnknownSession, sessionID)
	case t.live || t.starting:
		c.mu.Unlock()
		return fmt.Errorf("%w: %q", ErrNotExited, sessionID)
	case c.liveCount() >= MaxSessions:
		c.mu.Unlock()
		return fmt.Errorf("%w: %d running", ErrTooManySessions, MaxSessions)
	}
	t.live = true
	t.warnings = warnings
	t.sess, t.inputs = nil, nil
	start := c.beginStart(t)
	c.mu.Unlock()

	c.publish(t)
	if err := c.start(t, start); err != nil {
		c.mu.Lock()
		if t.gen == start.gen {
			t.live = false
			t.status = session.StatusExited
		}
		c.mu.Unlock()
		c.publish(t)
		return err
	}
	return nil
}

// closeSession ends one session and removes its tab.
func (c *Controller) closeSession(sessionID string) error {
	c.mu.Lock()
	t, ok := c.tabs[sessionID]
	if !ok {
		err := c.missing(sessionID)
		c.mu.Unlock()
		return err
	}
	t.closed = true
	delete(c.tabs, sessionID)
	if t.starting {
		t.abandoned = true
		c.abandoned++
	}
	sess := t.sess
	// The tab was still in c.tabs, so Close has not run yet. Close waits for
	// this close too.
	c.wg.Add(1)
	c.mu.Unlock()
	defer c.wg.Done()

	t.stop()
	c.forget(t)
	c.publish(t)
	if sess == nil {
		// A running start sees t.closed and stops its own session.
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), sessionCloseTimeout)
	defer cancel()
	if err := sess.Close(ctx); err != nil {
		return fmt.Errorf("close session %s: %w", sessionID, err)
	}
	return nil
}

// running returns the session of a running tab.
func (c *Controller) running(sessionID string) (*session.Session, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	t, ok := c.tabs[sessionID]
	switch {
	case !ok:
		return nil, c.missing(sessionID)
	case !t.live || t.sess == nil:
		return nil, fmt.Errorf("%w: %q", ErrNotRunning, sessionID)
	}
	return t.sess, nil
}

func write(sess *session.Session, p string) error {
	if err := sess.Write([]byte(p)); err != nil {
		if errors.Is(err, session.ErrClosed) {
			return fmt.Errorf("%w: %w", ErrNotRunning, err)
		}
		return err
	}
	return nil
}

// list returns the open sessions in the order they were created.
func (c *Controller) list() []SessionInfo {
	c.mu.Lock()
	tabs := make([]*tab, 0, len(c.tabs))
	for _, t := range c.tabs {
		tabs = append(tabs, t)
	}
	slices.SortFunc(tabs, func(a, b *tab) int { return a.seq - b.seq })
	infos := make([]SessionInfo, 0, len(tabs))
	for _, t := range tabs {
		infos = append(infos, t.info())
	}
	c.mu.Unlock()
	return infos
}

// info returns the session:changed payload of t. Call it with c.mu held.
func (t *tab) info() SessionInfo {
	st := t.status
	if t.closed {
		st = StatusClosed
	}
	return SessionInfo{SessionID: t.id, Title: t.title, Status: st, Warnings: slices.Clone(t.warnings)}
}

// publish sends the current state of t as session:changed. After the closed
// state is sent once, it sends nothing more for t.
func (c *Controller) publish(t *tab) {
	c.emitMu.Lock()
	defer c.emitMu.Unlock()
	c.mu.Lock()
	if t.closedSent {
		c.mu.Unlock()
		return
	}
	t.closedSent = t.closed
	info := t.info()
	c.mu.Unlock()
	c.emit.Emit(EventSessionChanged, info)
}

// chat sends a transcript batch and updates the tab title from the first
// user message (spec §4.7). It runs on the follower's goroutine.
func (c *Controller) chat(t *tab, b transcript.Batch) {
	msgs := b.Messages
	if msgs == nil {
		msgs = []transcript.Message{}
	}

	c.mu.Lock()
	if t.closed {
		c.mu.Unlock()
		return
	}
	t.messages = applyBatch(t.messages, b.Replace, msgs)
	before := t.title
	if b.Replace {
		t.title, t.titled = DefaultTitle, false
	}
	if !t.titled {
		if title, ok := firstUserText(msgs); ok {
			t.title, t.titled = title, true
		}
	}
	changed := t.title != before
	c.mu.Unlock()
	c.emit.Emit(EventChatMessages, ChatMessages{SessionID: t.id, Replace: b.Replace, Messages: msgs})
	if changed {
		c.saveLater(t)
		c.publish(t)
	}
}

// save writes the current state of t to its session file (spec §4.8). It
// writes nothing for a closed tab. A failed write is logged, and the session
// goes on.
func (c *Controller) save(t *tab) {
	if c.saver == nil {
		return
	}
	c.saveMu.Lock()
	defer c.saveMu.Unlock()
	c.mu.Lock()
	if t.closed {
		c.mu.Unlock()
		return
	}
	t.saveQueued = false
	r := sessionstore.Record{SessionID: t.id, Title: t.title, Created: t.created, Transcript: t.lastTranscript}
	c.mu.Unlock()
	r.Surfaces = t.store.List()
	if err := c.saver.Save(r); err != nil {
		slog.Warn("save session failed", "session_id", t.id, "error", err)
	}
}

// saveLater saves t on a goroutine tracked by c.wg, so callers that hold
// a lock or answer the agent do not wait for the disk. A save that is queued
// and has not read the state yet covers this change too. The state is read
// when the save runs, so the file ends with the latest state.
func (c *Controller) saveLater(t *tab) {
	if c.saver == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed || t.closed || t.saveQueued {
		return
	}
	t.saveQueued = true
	c.wg.Go(func() { c.save(t) })
}

// forget deletes the session file of t. Call it after t is marked closed, so
// no later save writes the file again.
func (c *Controller) forget(t *tab) {
	if c.saver == nil {
		return
	}
	c.saveMu.Lock()
	defer c.saveMu.Unlock()
	if err := c.saver.Delete(t.id); err != nil {
		slog.Warn("delete saved session failed", "session_id", t.id, "error", err)
	}
}

// savedIDPattern is the form of session IDs newSession creates. It matches
// sessionstore's own check, which guards file names; this one keeps a bad
// record from becoming a tab.
var savedIDPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)

// Restore adds saved sessions as exited tabs in the given order and starts
// no agent (spec §4.8). It skips a record it cannot restore, drops a saved
// transcript path that fails spec §4.6, and reports both in the error.
func (c *Controller) Restore(records []sessionstore.Record) error {
	var errs []error
	for _, r := range records {
		if err := c.restore(r); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

func (c *Controller) restore(r sessionstore.Record) error {
	if !savedIDPattern.MatchString(r.SessionID) {
		return fmt.Errorf("%w: bad session id", ErrRestore)
	}
	store, err := surface.RestoreStore(r.Surfaces)
	if err != nil {
		return fmt.Errorf("%w: session %s: %w", ErrRestore, r.SessionID, err)
	}
	var path string
	var dropped error
	if r.Transcript != "" {
		if path, err = session.AdmitTranscript(r.Transcript); err != nil {
			dropped = fmt.Errorf("session %s: drop saved transcript: %w", r.SessionID, err)
		}
	}

	c.mu.Lock()
	switch {
	case c.closed:
		c.mu.Unlock()
		return ErrClosed
	case c.tabs[r.SessionID] != nil:
		c.mu.Unlock()
		return fmt.Errorf("%w: session %s repeats", ErrRestore, r.SessionID)
	}
	t := c.addTab(r.SessionID, store, []string{})
	t.live = false
	t.status = session.StatusExited
	t.created = r.Created
	switch {
	case !utf8.ValidString(r.Title):
		slog.Warn("saved session title is not valid UTF-8; using the default title", "session", r.SessionID)
	case r.Title != "":
		title := r.Title
		if runes := []rune(title); len(runes) > TitleRunes {
			title = string(runes[:TitleRunes])
		}
		t.title, t.titled = title, title != DefaultTitle
	}
	t.lastTranscript = path
	c.mu.Unlock()

	if path != "" {
		t.follower.SetPath(path)
	}
	c.publish(t)
	return dropped
}

// applyBatch returns view with one batch applied: a replacing batch becomes
// the whole view; otherwise a known ID is updated in place and a new ID is
// appended (spec §4.6).
func applyBatch(view []transcript.Message, replace bool, msgs []transcript.Message) []transcript.Message {
	if replace {
		return slices.Clone(msgs)
	}
	for _, m := range msgs {
		if i := slices.IndexFunc(view, func(v transcript.Message) bool { return v.ID == m.ID }); i >= 0 {
			view[i] = m
		} else {
			view = append(view, m)
		}
	}
	return view
}

// messages returns a copy of the session's conversation view.
func (c *Controller) messages(id string) ([]transcript.Message, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	t, ok := c.tabs[id]
	if !ok {
		return nil, c.missing(id)
	}
	out := make([]transcript.Message, len(t.messages))
	copy(out, t.messages)
	return out, nil
}

func firstUserText(msgs []transcript.Message) (string, bool) {
	for _, m := range msgs {
		if m.Role != transcript.RoleUser || m.Kind != transcript.KindText {
			continue
		}
		text := strings.TrimSpace(m.Text)
		if text == "" {
			continue
		}
		if r := []rune(text); len(r) > TitleRunes {
			text = string(r[:TitleRunes])
		}
		return text, true
	}
	return "", false
}

// resumeID returns the conversation to resume from the last transcript path:
// its file name without the extension, when that is a UUID (spec §4.7).
func resumeID(path string) string {
	if path == "" {
		return ""
	}
	base := filepath.Base(path)
	id := strings.TrimSuffix(base, filepath.Ext(base))
	if !uuidPattern.MatchString(id) {
		return ""
	}
	return id
}

func randomHex(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// sinks turns one agent start's notifications into frontend events tagged
// with the tab's session_id. Status and transcript reports of an older start
// or a closed tab are dropped.
type sinks struct {
	c   *Controller
	t   *tab
	gen int
}

func (s sinks) TerminalOutput(_ string, data []byte) {
	s.c.emit.Emit(EventTerminalOutput, TerminalOutput{
		SessionID: s.t.id,
		Data:      base64.StdEncoding.EncodeToString(data),
	})
}

// AgentStatus is called while the session holds its status lock, so it
// must not call back into the session.
func (s sinks) AgentStatus(_ string, st session.Status) {
	c, t := s.c, s.t
	c.mu.Lock()
	if t.closed || t.gen != s.gen {
		c.mu.Unlock()
		return
	}
	t.status = st
	if st == session.StatusExited {
		t.live = false
	}
	c.mu.Unlock()
	c.emit.Emit(EventAgentStatus, AgentStatus{SessionID: t.id, Status: st})
	c.publish(t)
}

func (s sinks) TranscriptPath(_, path string) {
	c, t := s.c, s.t
	c.mu.Lock()
	if t.closed || t.gen != s.gen {
		c.mu.Unlock()
		return
	}
	t.lastTranscript = path
	c.mu.Unlock()
	t.follower.SetPath(path)
	c.saveLater(t)
}

// Render draws a surface on the tab's canvas and saves the session.
func (s sinks) Render(sf surface.Surface) (surface.Surface, surface.Status, error) {
	out, st, err := s.t.renderer.Render(sf)
	if err != nil {
		return out, st, err
	}
	s.c.saveLater(s.t)
	return out, st, nil
}

func (s sinks) InputClosed(ic mcpserver.InputClosed) {
	// End the stored form first, so a reload after input:closed shows it
	// ended. A replaced form keeps its new state (spec §5.2).
	if s.t.store.CloseInput(ic.SurfaceID, ic.Revision, surface.InputState(ic.Status)) {
		s.c.saveLater(s.t)
	}
	s.c.emit.Emit(EventInputClosed, InputClosed{
		SessionID: s.t.id,
		SurfaceID: ic.SurfaceID,
		Revision:  ic.Revision,
		Status:    ic.Status,
	})
}

// SessionService is bound to the frontend. Every exported method is callable
// from the WebView, so none takes a path, a command line argument, or an
// environment variable.
type SessionService struct {
	c *Controller
}

// New starts a session in the agent working directory and returns its
// session_id.
func (s *SessionService) New() (string, error) { return s.c.newSession() }

// Reopen starts a new agent for an exited session (spec §4.7).
func (s *SessionService) Reopen(sessionID string) error { return s.c.reopen(sessionID) }

// Close ends a session (spec §4.3) and removes its tab.
func (s *SessionService) Close(sessionID string) error { return s.c.closeSession(sessionID) }

// List returns the open sessions in the order they were created.
func (s *SessionService) List() []SessionInfo { return s.c.list() }

// closedErrorJSON is the cause the frontend sees for ErrClosed (spec §4.7).
var closedErrorJSON = []byte(`{"code":"closed"}`)

// MarshalError gives binding errors the frontend must tell apart a code
// (docs/errors.md §3). It returns nil for other errors so Wails falls back to
// its default marshaling. Register it as the service's MarshalError.
func MarshalError(err error) []byte {
	if errors.Is(err, ErrClosed) {
		return closedErrorJSON
	}
	return nil
}

// Messages returns the session's current conversation view (spec §4.6).
func (s *SessionService) Messages(sessionID string) ([]transcript.Message, error) {
	return s.c.messages(sessionID)
}

// Send pastes text into the session's terminal and submits it (spec §4.6).
// It strips ESC so the text cannot end the paste early.
func (s *SessionService) Send(sessionID, text string) error {
	sess, err := s.c.running(sessionID)
	if err != nil {
		return err
	}
	switch {
	case !utf8.ValidString(text):
		return fmt.Errorf("%w: not UTF-8", ErrInvalidText)
	case len(text) > MaxSendBytes:
		return fmt.Errorf("%w: longer than %d bytes", ErrInvalidText, MaxSendBytes)
	}
	text = strings.ReplaceAll(text, "\x1b", "")
	if strings.TrimSpace(text) == "" {
		return fmt.Errorf("%w: empty", ErrInvalidText)
	}
	text = strings.ReplaceAll(text, "\r\n", "\r")
	text = strings.ReplaceAll(text, "\n", "\r")
	if err := write(sess, pasteStart+text+pasteEnd); err != nil {
		return err
	}
	return write(sess, "\r")
}

// TerminalService is bound to the frontend. Every exported method is callable
// from the WebView, so it only writes to and resizes a session's PTY.
type TerminalService struct {
	c *Controller
}

// Write sends user input to the session's terminal.
func (t *TerminalService) Write(sessionID, data string) error {
	sess, err := t.c.running(sessionID)
	if err != nil {
		return err
	}
	return write(sess, data)
}

// Resize changes the session's terminal size. While the session starts or
// has exited, it sets the size the next start uses.
func (t *TerminalService) Resize(sessionID string, cols, rows int) error {
	if cols < 1 || cols > math.MaxUint16 || rows < 1 || rows > math.MaxUint16 {
		return fmt.Errorf("%w: %dx%d", ErrInvalidSize, cols, rows)
	}
	tb, err := t.c.lookup(sessionID)
	if err != nil {
		return err
	}
	c := t.c
	tb.resizeMu.Lock()
	defer tb.resizeMu.Unlock()
	c.mu.Lock()
	tb.cols, tb.rows = uint16(cols), uint16(rows)
	var sess *session.Session
	if tb.live {
		sess = tb.sess
	}
	c.mu.Unlock()
	if sess == nil {
		return nil
	}
	if err := sess.Resize(uint16(cols), uint16(rows)); err != nil && !errors.Is(err, session.ErrClosed) {
		return err
	}
	return nil
}
