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
	"unicode"
	"unicode/utf8"

	"github.com/doodlincorp/metamong/internal/canvas"
	"github.com/doodlincorp/metamong/internal/claudetrust"
	"github.com/doodlincorp/metamong/internal/mcpapproval"
	"github.com/doodlincorp/metamong/internal/mcpserver"
	"github.com/doodlincorp/metamong/internal/session"
	"github.com/doodlincorp/metamong/internal/sessionstore"
	"github.com/doodlincorp/metamong/internal/surface"
	"github.com/doodlincorp/metamong/internal/transcript"
	"github.com/doodlincorp/metamong/internal/uierr"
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
	// EventPermissionsChanged carries the session ID whose pending list changed.
	EventPermissionsChanged = "permission:changed"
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
	// DefaultTitle is the tab title before the first user message. It is empty;
	// the frontend shows its own "new session" text (spec §4.14).
	DefaultTitle = ""

	// legacyDefaultTitle is the title older versions saved for a session
	// without a user message. Restore treats it as no title.
	legacyDefaultTitle = "새 세션"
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
	End  uint64 `json:"end"`
}

const terminalReplayLimit = 1 << 20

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
	SessionID             string         `json:"session_id"`
	Title                 string         `json:"title"`
	Status                session.Status `json:"status"`
	ChatPermissions       bool           `json:"chat_permissions,omitempty"`
	ModelVersion          string         `json:"model_version,omitempty"`
	FastModeRequested     bool           `json:"fast_mode_requested,omitempty"`
	RequestedModel        string         `json:"requested_model,omitempty"`
	RequestedEffort       string         `json:"requested_effort,omitempty"`
	CanFork               bool           `json:"can_fork,omitempty"`
	PermissionMode        string         `json:"permission_mode,omitempty"`
	ReceivedPromptID      string         `json:"received_prompt_id,omitempty"`
	CompletedPromptID     string         `json:"completed_prompt_id,omitempty"`
	CompletedPromptFailed bool           `json:"completed_prompt_failed,omitempty"`
	Usage                 *session.Usage `json:"usage,omitempty"`
	// Interrupted means the app quit while Claude was mid-reply, and the
	// session has not been reopened since (spec §4.8).
	Interrupted bool `json:"interrupted,omitempty"`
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
	// MCPApprovals keeps the user's .mcp.json server decisions (spec
	// §4.2.2). Nil asks for none and lets Claude ask in its terminal.
	MCPApprovals *mcpapproval.Store
	// ClaudeConfigFile is Claude Code's user config file, where folder trust
	// is read and recorded (spec §4.2.3). Empty asks for no trust and lets
	// Claude ask in its terminal.
	ClaudeConfigFile string
	// AttachmentsDir holds one attachment folder per session (spec §4.6).
	// Empty turns attachments off.
	AttachmentsDir string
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
	// approvals is the .mcp.json decision store, or nil.
	approvals *mcpapproval.Store
	// trustFile is Claude's config file for folder trust, or empty.
	trustFile string
	// attachments is Config.AttachmentsDir.
	attachments string
	term        *TerminalService
	sessions    *SessionService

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
	// loginEmitMu makes a change of the running login and its login:changed
	// event one step, so events of an ended login never follow those of a
	// newer one. Lock it before mu.
	loginEmitMu sync.Mutex

	mu     sync.Mutex
	closed bool
	tabs   map[string]*tab
	// login is the running "claude auth login", or nil.
	login *loginRun
	seq   int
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

	// inputMu keeps terminal input ordered across paste and submit writes.
	inputMu sync.Mutex

	// resizeMu orders terminal size changes so the last stored size is the
	// last one applied. Lock it before Controller.mu.
	resizeMu sync.Mutex

	created               time.Time
	title                 string
	titled                bool
	status                session.Status
	permissionMode        string
	launchOptions         launchOptions
	promptReceipt         *promptReceipt
	receivedPromptID      string
	completedPromptID     string
	completedPromptFailed bool
	claudePromptID        string
	usage                 *session.Usage
	warnings              []string
	lastTranscript        string
	// interrupted means the app quit mid-reply and the tab was not reopened
	// since. It needs a transcript to resume.
	interrupted bool
	// saveQueued is true while a background save of t waits to read its
	// state, so a burst of changes writes the file once.
	saveQueued bool
	// messages is the conversation view built from the batches sent so far
	// (spec §4.6), so a view that mounts late can load it.
	messages       []transcript.Message
	bashChanges    bashChangeHistory
	terminalOutput []byte
	terminalEnd    uint64
	// gen counts agent starts. Sinks of an older start are ignored.
	gen    int
	sess   *session.Session
	inputs *mcpserver.Inputs
	// starting means an agent start runs. Reopen waits until it ends.
	starting   bool
	restarting bool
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
	// forgotten means the user closed the session and its file is deleted,
	// so no save may write it again. App Close leaves it false, so a save
	// queued before Close still writes the file.
	forgotten bool
}

// NewController returns a Controller that starts agents with cfg.Launcher in
// cfg.Dir and sends events through cfg.Emitter.
func NewController(cfg Config) *Controller {
	c := &Controller{
		launcher: cfg.Launcher, emit: cfg.Emitter, dir: cfg.Dir, saver: cfg.Saver,
		approvals: cfg.MCPApprovals, trustFile: cfg.ClaudeConfigFile, attachments: cfg.AttachmentsDir,
		tabs: map[string]*tab{},
	}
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

// RunningStore returns the store of a running session and its exit signal.
func (c *Controller) RunningStore(sessionID string) (*surface.Store, <-chan struct{}, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	t, ok := c.tabs[sessionID]
	switch {
	case !ok:
		return nil, nil, c.missing(sessionID)
	case !t.live || t.sess == nil:
		return nil, nil, ErrNotRunning
	}
	return t.store, t.sess.Exited(), nil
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
	if c.login != nil {
		c.login.cancelled = true
		c.login.cancel()
	}
	tabs := make([]*tab, 0, len(c.tabs))
	sessions := make(map[*tab]*session.Session, len(c.tabs))
	var interrupted []*tab
	for _, t := range c.tabs {
		t.closed = true
		tabs = append(tabs, t)
		if t.sess != nil {
			sessions[t] = t.sess
		}
		if t.live && (t.status == session.StatusWorking || t.status == session.StatusBlocked) && resumeID(t.lastTranscript) != "" {
			t.interrupted = true
			interrupted = append(interrupted, t)
		}
	}
	clear(c.tabs)
	c.mu.Unlock()

	// Remember the sessions cut off mid-reply so the next launch can offer to
	// continue them (spec §4.8).
	for _, t := range interrupted {
		c.save(t)
	}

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
	// Saved sessions keep their transcripts, but attachment files last only
	// while the app runs (spec §4.6).
	for _, t := range tabs {
		c.removeAttachments(t.id)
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
func (c *Controller) newSession(model, forkFrom, checkpoint string) (string, error) {
	warnings, err := workdir.Prepare(c.dir)
	if err != nil {
		return "", fmt.Errorf("prepare agent working directory: %w", err)
	}
	if err := c.requireReady(); err != nil {
		return "", err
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
	resume := resumeID(checkpoint)
	if forkFrom != "" {
		original := c.tabs[forkFrom]
		if original == nil {
			c.mu.Unlock()
			return "", ErrUnknownSession
		}
		resume = resumeID(original.lastTranscript)
		if resume == "" || !original.finishedResponding() {
			c.mu.Unlock()
			return "", uierr.New("fork_unavailable", "no conversation record to fork yet")
		}
	}
	t := c.addTab(id, surface.NewStore(), warnings)
	t.created = time.Now()
	t.lastTranscript = checkpoint
	start := c.beginStart(t)
	start.model = model
	t.launchOptions = start.launchOptions
	start.resume, start.fork = resume, forkFrom != ""
	c.mu.Unlock()

	if checkpoint != "" {
		t.follower.SetPath(checkpoint)
	}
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
	launchOptions
	gen        int
	resume     string
	transcript string
	fork       bool
	cols, rows uint16
}

type launchOptions struct {
	model, effort, permissionMode string
	fastMode                      *bool
}

func savedLaunchOptions(r sessionstore.Record) launchOptions {
	if !session.ValidModel(r.Model) || !validEffort(r.Effort) {
		return launchOptions{}
	}
	options := launchOptions{model: r.Model, effort: r.Effort}
	if r.FastMode != nil && (r.Model == "opus" || !*r.FastMode) {
		requested := *r.FastMode
		options.fastMode = &requested
	}
	return options
}

// beginStart marks t as starting and adds the start to c.wg. Call it with
// c.mu held and c.closed false. The caller must run c.start next.
func (c *Controller) beginStart(t *tab) startPlan {
	t.gen++
	t.terminalOutput = nil
	t.status = StatusIdle
	t.permissionMode = ""
	t.promptReceipt = nil
	t.receivedPromptID = ""
	t.completedPromptID, t.claudePromptID = "", ""
	t.completedPromptFailed = false
	t.usage = nil
	t.starting = true
	c.wg.Add(1)
	return startPlan{gen: t.gen, resume: resumeID(t.lastTranscript), transcript: t.lastTranscript, cols: t.cols, rows: t.rows}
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
	mcp, err := c.mcpDecisions()
	if err != nil {
		return err
	}
	if len(mcp.Pending) > 0 {
		// A server came after requireReady; Claude would ask in its terminal.
		return ErrMCPApprovalRequired
	}
	addDir, err := c.attachmentDir(t.id)
	if err != nil {
		return err
	}
	s := sinks{c: c, t: t, gen: p.gen}
	inputs := mcpserver.NewInputs(s)
	sess, err := session.Start(session.Config{
		Launcher:           c.launcher,
		Renderer:           s,
		Inputs:             inputs,
		Output:             s,
		Status:             s,
		Transcript:         s,
		InitialTranscript:  p.transcript,
		PermissionsChanged: s.permissionsChanged,
		Dir:                c.dir,
		Resume:             p.resume,
		Fork:               p.fork,
		Model:              p.model,
		Effort:             p.effort,
		FastMode:           p.fastMode,
		EnabledMCPServers:  mcp.Enabled,
		DisabledMCPServers: mcp.Disabled,
		PermissionMode:     p.permissionMode,
		AddDir:             addDir,
		Cols:               p.cols,
		Rows:               p.rows,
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
		// Close or the single-session close removed the folder before
		// start made it again.
		defer c.removeAttachments(t.id)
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
	t.closed, t.forgotten = true, true
	if c.tabs[t.id] == t {
		delete(c.tabs, t.id)
	}
	c.mu.Unlock()
	t.stop()
	c.forget(t)
	c.publish(t)
}

// reopen starts a new agent for an exited tab (spec §4.7).
func (c *Controller) reopen(sessionID string, options *launchOptions) error {
	if _, err := c.lookup(sessionID); err != nil {
		return err
	}
	warnings, err := workdir.Prepare(c.dir)
	if err != nil {
		return fmt.Errorf("prepare agent working directory: %w", err)
	}
	if err := c.requireReady(); err != nil {
		return err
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
	if options != nil {
		t.launchOptions = *options
	}
	start.launchOptions = t.launchOptions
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
	c.mu.Lock()
	wasInterrupted := t.interrupted
	t.interrupted = false
	c.mu.Unlock()
	if wasInterrupted {
		c.publish(t)
	}
	if options != nil || wasInterrupted {
		c.saveLater(t)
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
	t.closed, t.forgotten = true, true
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
	case !t.live || t.sess == nil || t.restarting:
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

func (c *Controller) withTerminalInput(id string, send func(*session.Session) error) error {
	t, err := c.lookup(id)
	if err != nil {
		return err
	}
	t.inputMu.Lock()
	defer t.inputMu.Unlock()
	sess, err := c.running(id)
	if err != nil {
		return err
	}
	return send(sess)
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
	return SessionInfo{
		SessionID: t.id, Title: t.title, Status: st, Warnings: slices.Clone(t.warnings),
		ChatPermissions:       t.live && t.sess != nil && t.sess.ChatHandlesPermissions(),
		ModelVersion:          t.observedModel(),
		FastModeRequested:     t.launchOptions.fastMode != nil && *t.launchOptions.fastMode,
		RequestedModel:        t.launchOptions.model,
		RequestedEffort:       t.launchOptions.effort,
		CanFork:               !t.starting && resumeID(t.lastTranscript) != "",
		PermissionMode:        t.permissionMode,
		ReceivedPromptID:      t.receivedPromptID,
		CompletedPromptID:     t.completedPromptID,
		CompletedPromptFailed: t.completedPromptFailed,
		Usage:                 t.usage,
		Interrupted:           t.interrupted,
	}
}

func (t *tab) observedModel() string {
	if t.usage != nil && t.usage.Model != nil {
		return t.usage.Model.ID
	}
	return transcript.LastModel(t.messages)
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

// chat sends a transcript batch and updates the tab title from Claude's AI
// title, or else the first user message (spec §4.7). It runs on the
// follower's goroutine.
func (c *Controller) chat(t *tab, b transcript.Batch) {
	msgs, aiTitle := transcript.SplitTitle(b.Messages)

	c.mu.Lock()
	if t.closed {
		c.mu.Unlock()
		return
	}
	modelBefore := transcript.LastModel(t.messages)
	for i := range msgs {
		if msgs[i].Completed {
			msgs[i].ChangedPaths = t.bashChanges.paths[msgs[i].ToolUseID]
		}
	}
	t.messages = applyBatch(t.messages, b.Replace, msgs)
	modelChanged := modelBefore != transcript.LastModel(t.messages)
	before := t.title
	if b.Replace {
		t.title, t.titled = DefaultTitle, false
	}
	if aiTitle != "" {
		t.title, t.titled = clipTitle(aiTitle), true
	} else if !t.titled {
		if title, ok := firstUserText(msgs); ok {
			t.title, t.titled = title, true
		}
	}
	changed := t.title != before
	c.mu.Unlock()
	if b.Replace || len(msgs) > 0 {
		c.emit.Emit(EventChatMessages, ChatMessages{SessionID: t.id, Replace: b.Replace, Messages: msgs})
	}
	if changed {
		c.saveLater(t)
	}
	if changed || modelChanged {
		c.publish(t)
	}
}

// save writes the current state of t to its session file (spec §4.8). It
// writes nothing for a tab the user closed; a save queued before the app closes
// still writes. A failed write is logged, and the session goes on.
func (c *Controller) save(t *tab) {
	if c.saver == nil {
		return
	}
	c.saveMu.Lock()
	defer c.saveMu.Unlock()
	c.mu.Lock()
	if t.forgotten {
		c.mu.Unlock()
		return
	}
	t.saveQueued = false
	r := sessionstore.Record{
		SessionID: t.id, Title: t.title, Created: t.created, Transcript: t.lastTranscript,
		Model: t.launchOptions.model, Effort: t.launchOptions.effort, FastMode: t.launchOptions.fastMode,
		Interrupted: t.interrupted,
	}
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

// forget deletes the session file and the attachment folder of t. Call it
// after t is marked closed, so no later save writes the file again.
func (c *Controller) forget(t *tab) {
	c.removeAttachments(t.id)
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
	t.launchOptions = savedLaunchOptions(r)
	switch {
	case !utf8.ValidString(r.Title):
		slog.Warn("saved session title is not valid UTF-8; using the default title", "session", r.SessionID)
	case r.Title == legacyDefaultTitle:
		// Saved by an older version before the first user message.
	case r.Title != "":
		title := r.Title
		if runes := []rune(title); len(runes) > TitleRunes {
			title = string(runes[:TitleRunes])
		}
		t.title, t.titled = title, true
	}
	t.lastTranscript = path
	t.interrupted = r.Interrupted && resumeID(path) != ""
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
		// A slash command such as "/context" says nothing about the conversation.
		if text == "" || strings.HasPrefix(text, "/") {
			continue
		}
		return clipTitle(text), true
	}
	return "", false
}

// clipTitle keeps the first TitleRunes runes of a title.
func clipTitle(text string) string {
	if r := []rune(text); len(r) > TitleRunes {
		return string(r[:TitleRunes])
	}
	return text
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
	s.c.mu.Lock()
	if s.t.closed || s.t.gen != s.gen {
		s.c.mu.Unlock()
		return
	}
	s.t.terminalEnd += uint64(len(data))
	end := s.t.terminalEnd
	if len(data) >= terminalReplayLimit {
		s.t.terminalOutput = append(s.t.terminalOutput[:0], data[len(data)-terminalReplayLimit:]...)
	} else {
		excess := len(s.t.terminalOutput) + len(data) - terminalReplayLimit
		if excess > 0 {
			s.t.terminalOutput = slices.Delete(s.t.terminalOutput, 0, excess)
		}
		s.t.terminalOutput = append(s.t.terminalOutput, data...)
	}
	s.c.mu.Unlock()
	s.c.emit.Emit(EventTerminalOutput, TerminalOutput{
		SessionID: s.t.id,
		Data:      base64.StdEncoding.EncodeToString(data),
		End:       end,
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

func (s sinks) AgentUsage(_ string, usage *session.Usage) {
	c, t := s.c, s.t
	c.mu.Lock()
	if t.closed || !t.live || t.gen != s.gen {
		c.mu.Unlock()
		return
	}
	t.usage = mergeUsage(t.usage, usage, time.Now().Unix())
	c.mu.Unlock()
	c.publish(t)
}

func mergeUsage(previous, current *session.Usage, now int64) *session.Usage {
	merged := *current
	if previous == nil {
		return &merged
	}
	if merged.Context == nil {
		merged.Context = previous.Context
	}
	if merged.Model == nil {
		merged.Model = previous.Model
	}
	var rates session.RateUsage
	if merged.Rates != nil {
		rates = *merged.Rates
	}
	if previous.Rates != nil {
		rates.FiveHour = keepUsageWindow(rates.FiveHour, previous.Rates.FiveHour, now)
		rates.SevenDay = keepUsageWindow(rates.SevenDay, previous.Rates.SevenDay, now)
	}
	if rates.FiveHour != nil || rates.SevenDay != nil {
		merged.Rates = &rates
	}
	return &merged
}

func keepUsageWindow(current, previous *session.UsageWindow, now int64) *session.UsageWindow {
	if current != nil {
		return current
	}
	if previous != nil && (previous.Reset == 0 || previous.Reset > now) {
		return previous
	}
	return nil
}

func (s sinks) AgentPermissionMode(_, mode string) {
	c, t := s.c, s.t
	c.mu.Lock()
	if t.closed || !t.live || t.gen != s.gen || mode == t.permissionMode {
		c.mu.Unlock()
		return
	}
	t.permissionMode = mode
	c.mu.Unlock()
	c.publish(t)
}

func (s sinks) TranscriptPath(_, path string) {
	c, t := s.c, s.t
	c.mu.Lock()
	if t.closed || t.gen != s.gen {
		c.mu.Unlock()
		return
	}
	wasForkable := resumeID(t.lastTranscript) != ""
	if t.lastTranscript != "" && t.lastTranscript != path {
		t.bashChanges = bashChangeHistory{}
	}
	t.lastTranscript = path
	forkable := resumeID(path) != ""
	c.mu.Unlock()
	t.follower.SetPath(path)
	c.saveLater(t)
	if wasForkable != forkable {
		c.publish(t)
	}
}

func (s sinks) permissionsChanged() {
	s.c.mu.Lock()
	current := !s.t.closed && s.t.gen == s.gen
	s.c.mu.Unlock()
	if current {
		s.c.emit.Emit(EventPermissionsChanged, s.t.id)
	}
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
func (s *SessionService) New() (string, error) { return s.c.newSession("", "", "") }

// Fork starts a new tab with a copy of the Claude conversation.
func (s *SessionService) Fork(sessionID string) (string, error) {
	if _, err := s.c.lookup(sessionID); err != nil {
		return "", err
	}
	return s.c.newSession("", sessionID, "")
}

// NewWithModel starts a new Claude session with the selected model.
func (s *SessionService) NewWithModel(model string) (string, error) {
	if !session.ValidModel(model) {
		return "", uierr.New("unsupported_model", "unsupported Claude model")
	}
	return s.c.newSession(model, "", "")
}

// Reopen starts a new agent for an exited session (spec §4.7).
func (s *SessionService) Reopen(sessionID string) error { return s.c.reopen(sessionID, nil) }

// ChangeModel resumes the conversation in the same tab with a new model.
func (s *SessionService) ChangeModel(sessionID, model, effort string, fastMode bool) error {
	if fastMode && model != "opus" {
		return uierr.New("fast_mode_needs_opus", "fast mode needs Opus")
	}
	if !session.ValidModel(model) {
		return uierr.New("unsupported_model", "unsupported Claude model")
	}
	if !validEffort(effort) {
		return uierr.New("unsupported_effort", "unsupported Claude effort")
	}
	return s.restartWithOptions(sessionID, func(options *launchOptions) {
		options.model, options.effort, options.fastMode = model, effort, &fastMode
	})
}

// ChangePermissionMode resumes an idle conversation under the chosen mode.
func (s *SessionService) ChangePermissionMode(sessionID, mode string) error {
	if !session.ValidPermissionMode(mode) {
		return uierr.New("unsupported_permission_mode", "unsupported permission mode")
	}
	return s.restartWithOptions(sessionID, func(options *launchOptions) {
		options.permissionMode = mode
	})
}

func (s *SessionService) restartWithOptions(sessionID string, update func(*launchOptions)) error {
	c := s.c
	c.mu.Lock()
	t := c.tabs[sessionID]
	if c.closed || !t.canRestart() {
		c.mu.Unlock()
		return uierr.New("settings_busy", "session settings change after the conversation is recorded and Claude finishes responding")
	}
	sess := t.sess
	options := t.launchOptions
	update(&options)
	t.restarting = true
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		t.restarting = false
		c.mu.Unlock()
	}()
	if sess.WaitingForConfirmation() {
		return uierr.New("permission_pending", "a permission request is open")
	}
	// The restart closes the session first, so check the login and the MCP
	// decisions before that.
	if err := c.requireReady(); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), sessionCloseTimeout)
	defer cancel()
	if err := sess.Close(ctx); err != nil {
		return fmt.Errorf("stop agent to apply session settings: %w", err)
	}
	chat := sess.ChatHandlesPermissions()
	if err := c.reopen(sessionID, &options); err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if t.closed || t.sess == nil {
		return ErrClosed
	}
	return t.sess.SetChatPermissions(chat)
}

// finishedResponding reports whether the tab's agent is not starting and has
// no reply in progress. It is called with the controller lock held.
func (t *tab) finishedResponding() bool {
	return !t.starting && (t.status == StatusIdle || t.status == session.StatusDone || t.status == session.StatusExited)
}

// canRestart reports whether the tab can restart its agent with new
// launch options. It is called with the controller lock held.
func (t *tab) canRestart() bool {
	if t == nil || !t.live || t.sess == nil || t.restarting {
		return false
	}
	if t.status == StatusIdle && t.lastTranscript == "" {
		return true
	}
	return (t.status == StatusIdle || t.status == session.StatusDone) && resumeID(t.lastTranscript) != ""
}

// validEffort accepts the empty effort, which keeps Claude's default.
func validEffort(effort string) bool { return effort == "" || session.ValidEffort(effort) }

// Close ends a session (spec §4.3) and removes its tab.
func (s *SessionService) Close(sessionID string) error { return s.c.closeSession(sessionID) }

// DeleteCanvasPage deletes the confirmed page and its cards without closing the session.
func (s *SessionService) DeleteCanvasPage(sessionID, page string, cards []surface.Reference) error {
	t, err := s.c.lookup(sessionID)
	if err != nil {
		return err
	}
	if err := t.store.DeletePage(page, cards); err != nil {
		return canvasDeleteError(err)
	}
	s.c.save(t)
	return nil
}

// DeleteCanvasCard removes one card without closing the session.
func (s *SessionService) DeleteCanvasCard(sessionID string, card surface.Reference) error {
	t, err := s.c.lookup(sessionID)
	if err != nil {
		return err
	}
	if err := t.store.DeleteCard(card); err != nil {
		return canvasDeleteError(err)
	}
	s.c.save(t)
	return nil
}

// DeleteCanvasPanel removes a dedicated panel surface without closing the session.
func (s *SessionService) DeleteCanvasPanel(sessionID string, panel surface.Reference) error {
	t, err := s.c.lookup(sessionID)
	if err != nil {
		return err
	}
	if err := t.store.DeletePanel(panel); err != nil {
		return canvasDeleteError(err)
	}
	s.c.save(t)
	return nil
}

// UndoCanvasDelete restores the most recent canvas deletion in the session.
func (s *SessionService) UndoCanvasDelete(sessionID string) ([]surface.Surface, error) {
	t, err := s.c.lookup(sessionID)
	if err != nil {
		return nil, err
	}
	restored, err := t.store.UndoDelete()
	if err != nil {
		return nil, canvasDeleteError(err)
	}
	s.c.save(t)
	return restored, nil
}

func canvasDeleteError(err error) error {
	if errors.Is(err, surface.ErrWaitingForm) {
		return fmt.Errorf("%w: %w", uierr.New("form_waiting", "submit or cancel the waiting form first"), err)
	}
	return fmt.Errorf("%w: %w", uierr.New("canvas_changed", "the canvas changed"), err)
}

// List returns the open sessions in the order they were created.
func (s *SessionService) List() []SessionInfo { return s.c.list() }

// errorCodes maps sentinel errors to the code the frontend shows them by
// (spec §4.14). The first match wins.
var errorCodes = []struct {
	err  error
	code string
}{
	{ErrClosed, "closed"},
	{ErrUnknownSession, "unknown_session"},
	{ErrNotRunning, uierr.CodeNotRunning},
	{ErrNotExited, "not_exited"},
	{ErrTooManySessions, "too_many_sessions"},
	{ErrInvalidSize, "invalid_size"},
	{ErrInvalidText, "invalid_text"},
	{ErrNotificationsUnavailable, "notifications_unavailable"},
	{ErrRestore, "restore_failed"},
	{session.ErrAgentNotFound, "agent_not_found"},
	{ErrLoginRequired, "login_required"},
	{ErrLoginNotRunning, "login_not_running"},
	{ErrMCPApprovalRequired, "mcp_approval_required"},
	{ErrUnknownMCPServer, "unknown_mcp_server"},
	{ErrFolderTrustRequired, "folder_trust_required"},
	{ErrFolderTrustUnavailable, "folder_trust_unavailable"},
	{claudetrust.ErrInvalidConfig, "claude_config_invalid"},
	{mcpapproval.ErrInvalidConfig, "mcp_config_invalid"},
	{mcpapproval.ErrInvalidApprovals, "mcp_approvals_invalid"},
	{session.ErrInvalidLoginCode, "invalid_login_code"},
	{session.ErrMCPServerNameTaken, "mcp_name_taken"},
	{workdir.ErrUnsafe, "unsafe_workdir"},
}

// MarshalError gives binding errors a code the frontend shows in the UI
// language (docs/errors.md §3, spec §4.14). It returns nil for errors without
// a code so Wails falls back to its default marshaling. Register it as every
// bound service's MarshalError.
func MarshalError(err error) []byte {
	for _, c := range errorCodes {
		if errors.Is(err, c.err) {
			return uierr.CodeCause(c.code, nil)
		}
	}
	return uierr.Cause(err)
}

// Messages returns the session's current conversation view (spec §4.6).
func (s *SessionService) Messages(sessionID string) ([]transcript.Message, error) {
	return s.c.messages(sessionID)
}

// MCPServers reads health information for the current Claude workspace.
func (s *SessionService) MCPServers(sessionID string) ([]session.MCPServerStatus, error) {
	if _, err := s.c.running(sessionID); err != nil {
		return nil, err
	}
	launcher, ok := s.c.launcher.(interface {
		MCPInventory(context.Context, string) ([]session.MCPServerStatus, error)
	})
	if !ok {
		return nil, uierr.New("mcp_list_unavailable", "cannot list MCP servers in this Claude environment")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return launcher.MCPInventory(ctx, s.c.dir)
}

// Permissions returns the outstanding tool permission requests for one session.
func (s *SessionService) Permissions(sessionID string) ([]session.PermissionRequest, error) {
	sess, err := s.c.running(sessionID)
	if errors.Is(err, ErrNotRunning) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return sess.Permissions(), nil
}

// ResolvePermission responds to one outstanding tool permission request with
// "allow", "allow_session" or "deny" and an optional deny reason.
func (s *SessionService) ResolvePermission(sessionID, requestID, decision, reason string) error {
	sess, err := s.c.running(sessionID)
	if err != nil {
		return err
	}
	return sess.ResolvePermission(requestID, decision, reason)
}

// AnswerQuestion sends a response to one pending Claude question.
func (s *SessionService) AnswerQuestion(sessionID, requestID string, answers map[string][]string) error {
	sess, err := s.c.running(sessionID)
	if err != nil {
		return err
	}
	return sess.AnswerQuestion(requestID, answers)
}

// SetChatPermissions selects the view that handles new permission prompts.
func (s *SessionService) SetChatPermissions(sessionID string, chat bool) error {
	sess, err := s.c.running(sessionID)
	if err != nil {
		return err
	}
	return sess.SetChatPermissions(chat)
}

// Interrupt asks Claude to cancel its current interaction without ending the session.
func (s *SessionService) Interrupt(sessionID string) error {
	return s.c.withTerminalInput(sessionID, func(sess *session.Session) error {
		return write(sess, "\x1b")
	})
}

// Send pastes text into the session's terminal and submits it (spec §4.6).
// It strips terminal control characters from the pasted text.
func (s *SessionService) Send(sessionID, text string) error {
	return s.send(sessionID, text, "")
}

func (s *SessionService) send(sessionID, text, receiptID string) error {
	return s.c.withTerminalInput(sessionID, func(sess *session.Session) error {
		return s.sendToTerminal(sessionID, sess, text, receiptID)
	})
}

func (s *SessionService) sendToTerminal(sessionID string, sess *session.Session, text, receiptID string) error {
	if sess.WaitingForConfirmation() {
		return uierr.New("permission_pending", "a permission request is open")
	}
	switch {
	case !utf8.ValidString(text):
		return fmt.Errorf("%w: not UTF-8", ErrInvalidText)
	case len(text) > MaxSendBytes:
		return fmt.Errorf("%w: longer than %d bytes", ErrInvalidText, MaxSendBytes)
	}
	text = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\t' && r != '\r' && r != '\n' {
			return -1
		}
		return r
	}, text)
	if strings.TrimSpace(text) == "" {
		return fmt.Errorf("%w: empty", ErrInvalidText)
	}
	text = strings.ReplaceAll(text, "\r\n", "\r")
	text = strings.ReplaceAll(text, "\n", "\r")
	receipt, err := s.c.expectPrompt(sessionID, sess, text, receiptID)
	if err != nil {
		return err
	}
	err = pasteAndSubmit(text, func(data string) error { return write(sess, data) }, sess.WaitingForConfirmation)
	if err != nil {
		s.c.clearPrompt(sessionID, receipt)
	}
	return err
}

func pasteAndSubmit(text string, writeInput func(string) error, waitingForConfirmation func() bool) error {
	if err := writeInput(pasteStart + text + pasteEnd); err != nil {
		return err
	}
	if waitingForConfirmation() {
		return uierr.New("paste_interrupted", "a permission request opened during the paste; submission stopped")
	}
	return writeInput("\r")
}

// TerminalService is bound to the frontend. Every exported method is callable
// from the WebView, so it only writes to and resizes a session's PTY.
type TerminalService struct {
	c *Controller
}

// Output returns recent in-memory PTY output and its stream offset.
func (t *TerminalService) Output(sessionID string) (TerminalOutput, error) {
	tb, err := t.c.lookup(sessionID)
	if err != nil {
		return TerminalOutput{}, err
	}
	t.c.mu.Lock()
	data, end := slices.Clone(tb.terminalOutput), tb.terminalEnd
	t.c.mu.Unlock()
	return TerminalOutput{SessionID: sessionID, Data: base64.StdEncoding.EncodeToString(data), End: end}, nil
}

// Write sends user input to the session's terminal.
func (t *TerminalService) Write(sessionID, data string) error {
	return t.c.withTerminalInput(sessionID, func(sess *session.Session) error {
		if sess.ChatHandlesPermissions() {
			return uierr.New("terminal_view_required", "switch to the terminal view to type")
		}
		return write(sess, data)
	})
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
