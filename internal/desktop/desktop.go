// Package desktop joins one agent session to the desktop app (spec §4.5).
//
// It does not import Wails. main passes the Wails event manager in as an
// Emitter, binds only TerminalService, and calls the Controller from app
// lifecycle hooks and frontend event listeners. Session control is never
// bound, so the WebView cannot start or stop the agent.
package desktop

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"sync"
	"time"

	"github.com/doodlincorp/metamong/internal/mcpserver"
	"github.com/doodlincorp/metamong/internal/session"
)

// Event names (spec §4.5).
const (
	// EventTerminalOutput carries TerminalOutput to the frontend.
	EventTerminalOutput = "terminal:output"
	// EventAgentStatus carries AgentStatus to the frontend.
	EventAgentStatus = "agent:status"
	// EventInputClosed carries mcpserver.InputClosed to the frontend.
	EventInputClosed = "input:closed"
	// EventFormSubmit carries FormSubmit from the frontend.
	EventFormSubmit = "form:submit"
	// EventFormCancel carries FormCancel from the frontend.
	EventFormCancel = "form:cancel"
)

var (
	// ErrNoSession means no agent session is running yet.
	ErrNoSession = errors.New("no agent session")
	// ErrAlreadyStarted means Start was already called. The app runs one
	// session (spec §4.2).
	ErrAlreadyStarted = errors.New("agent session already started")
	// ErrClosed means Close was called, so no session can start.
	ErrClosed = errors.New("desktop controller closed")
	// ErrInvalidSize means a terminal size is outside 1-65535.
	ErrInvalidSize = errors.New("invalid terminal size")
)

// abandonedCloseTimeout bounds stopping a session that finished starting
// after Close was called.
const abandonedCloseTimeout = 10 * time.Second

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

// FormSubmit is the form:submit payload.
type FormSubmit struct {
	SurfaceID string         `json:"surface_id"`
	Revision  uint64         `json:"revision"`
	Values    map[string]any `json:"values"`
}

// FormCancel is the form:cancel payload.
type FormCancel struct {
	SurfaceID string `json:"surface_id"`
	Revision  uint64 `json:"revision"`
}

// Controller owns the app's one agent session. It is not bound to the
// frontend.
type Controller struct {
	launcher session.AgentLauncher
	renderer mcpserver.Renderer
	events   events
	term     *TerminalService

	// resizeMu orders terminal size changes so the last stored size is the
	// last one applied. Lock it before mu.
	resizeMu sync.Mutex

	mu sync.Mutex
	// starting is closed when the running Start call ends. It is nil when
	// no Start call is running.
	starting chan struct{}
	started  bool
	closed   bool
	sess     *session.Session
	inputs   *mcpserver.Inputs
	// cols and rows are the last size the frontend asked for. Zero means
	// none yet.
	cols, rows uint16
}

// NewController returns a Controller that starts the agent with launcher and
// sends its events through emitter.
func NewController(launcher session.AgentLauncher, renderer mcpserver.Renderer, emitter Emitter) *Controller {
	c := &Controller{launcher: launcher, renderer: renderer, events: events{emit: emitter}}
	c.term = &TerminalService{c: c}
	return c
}

// Terminal returns the service to bind for terminal input.
func (c *Controller) Terminal() *TerminalService { return c.term }

// Start runs the agent in dir. It can succeed only once, and never after
// Close. If Close is called while Start runs, Start returns ErrClosed.
func (c *Controller) Start(dir string) error {
	c.mu.Lock()
	switch {
	case c.closed:
		c.mu.Unlock()
		return ErrClosed
	case c.started:
		c.mu.Unlock()
		return ErrAlreadyStarted
	}
	c.started = true
	done := make(chan struct{})
	c.starting = done
	cols, rows := c.cols, c.rows
	c.mu.Unlock()

	inputs := mcpserver.NewInputs(c.events)
	sess, err := session.Start(session.Config{
		Launcher: c.launcher,
		Renderer: c.renderer,
		Inputs:   inputs,
		Output:   c.events,
		Status:   c.events,
		Dir:      dir,
		Cols:     cols,
		Rows:     rows,
	})
	// Close waits for done, so it sees the session only once attach ends.
	defer func() {
		c.mu.Lock()
		c.starting = nil
		c.mu.Unlock()
		close(done)
	}()
	if err != nil {
		return fmt.Errorf("start agent session: %w", err)
	}
	return c.attach(sess, inputs, cols, rows)
}

// attach makes sess the current session and applies any size the frontend
// asked for while it started. If Close was called meanwhile, it stops sess
// and returns ErrClosed, because Close may have stopped waiting.
func (c *Controller) attach(sess *session.Session, inputs *mcpserver.Inputs, cols, rows uint16) error {
	c.resizeMu.Lock()
	defer c.resizeMu.Unlock()
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), abandonedCloseTimeout)
		defer cancel()
		if err := sess.Close(ctx); err != nil {
			return fmt.Errorf("%w: close agent session: %w", ErrClosed, err)
		}
		return ErrClosed
	}
	c.sess, c.inputs = sess, inputs
	lateCols, lateRows := c.cols, c.rows
	c.mu.Unlock()

	if lateCols == cols && lateRows == rows {
		return nil
	}
	// Best effort (spec §4.2): the session is already usable, so a failed
	// late size is not a start failure. The PTY keeps its first size until the
	// frontend's next Resize.
	if err := sess.Resize(lateCols, lateRows); err != nil {
		slog.Warn("apply terminal size", "cols", lateCols, "rows", lateRows, "err", err)
	}
	return nil
}

// Submit ends the pending request_input call for the form as submitted.
func (c *Controller) Submit(f FormSubmit) error {
	in, err := c.currentInputs()
	if err != nil {
		return err
	}
	return in.Submit(f.SurfaceID, f.Revision, f.Values)
}

// Cancel ends the pending request_input call for the form as cancelled.
func (c *Controller) Cancel(f FormCancel) error {
	in, err := c.currentInputs()
	if err != nil {
		return err
	}
	return in.Cancel(f.SurfaceID, f.Revision)
}

func (c *Controller) currentInputs() (*mcpserver.Inputs, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.inputs == nil {
		return nil, ErrNoSession
	}
	return c.inputs, nil
}

// Close stops the session (spec §4.3) and keeps any later Start from
// running. It waits for a running Start call first. If ctx ends before that
// call does, the call stops its own session. Close without a session returns
// nil.
func (c *Controller) Close(ctx context.Context) error {
	c.mu.Lock()
	c.closed = true
	starting := c.starting
	c.mu.Unlock()

	if starting != nil {
		select {
		case <-starting:
		case <-ctx.Done():
			return fmt.Errorf("wait for session start: %w", ctx.Err())
		}
	}
	c.mu.Lock()
	sess := c.sess
	c.mu.Unlock()
	if sess == nil {
		return nil
	}
	if err := sess.Close(ctx); err != nil {
		return fmt.Errorf("close agent session: %w", err)
	}
	return nil
}

func (c *Controller) session() (*session.Session, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.sess == nil {
		return nil, ErrNoSession
	}
	return c.sess, nil
}

// TerminalService is bound to the frontend. Every exported method is callable
// from the WebView, so it only writes to and resizes the current PTY.
type TerminalService struct {
	c *Controller
}

// Write sends user input to the agent's terminal.
func (t *TerminalService) Write(data string) error {
	sess, err := t.c.session()
	if err != nil {
		return err
	}
	return sess.Write([]byte(data))
}

// Resize changes the terminal size. Before the session starts, it sets the
// session's first size.
func (t *TerminalService) Resize(cols, rows int) error {
	if cols < 1 || cols > math.MaxUint16 || rows < 1 || rows > math.MaxUint16 {
		return fmt.Errorf("%w: %dx%d", ErrInvalidSize, cols, rows)
	}
	c := t.c
	c.resizeMu.Lock()
	defer c.resizeMu.Unlock()
	c.mu.Lock()
	c.cols, c.rows = uint16(cols), uint16(rows)
	sess := c.sess
	c.mu.Unlock()
	if sess == nil {
		return nil
	}
	return sess.Resize(uint16(cols), uint16(rows))
}

// events turns session and input notifications into frontend events.
type events struct {
	emit Emitter
}

func (e events) TerminalOutput(sessionID string, data []byte) {
	e.emit.Emit(EventTerminalOutput, TerminalOutput{
		SessionID: sessionID,
		Data:      base64.StdEncoding.EncodeToString(data),
	})
}

func (e events) AgentStatus(sessionID string, st session.Status) {
	e.emit.Emit(EventAgentStatus, AgentStatus{SessionID: sessionID, Status: st})
}

func (e events) InputClosed(c mcpserver.InputClosed) {
	e.emit.Emit(EventInputClosed, c)
}
