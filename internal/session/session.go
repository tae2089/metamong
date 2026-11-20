package session

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/doodlincorp/metamong/internal/mcpserver"
)

// DefaultKillTimeout is how long Close waits after SIGTERM before it kills
// the agent.
const DefaultKillTimeout = 3 * time.Second

const (
	tokenBytes     = 32
	sessionIDBytes = 16
	readChunkSize  = 32 << 10
	defaultCols    = 80
	defaultRows    = 24
)

var (
	// ErrInvalidConfig is returned by Start when a required Config field is
	// missing.
	ErrInvalidConfig = errors.New("invalid session config")
	// ErrClosed is returned by Write and Resize after Close.
	ErrClosed = errors.New("session closed")
)

// OutputSink receives batched PTY output. It is called from one goroutine.
// It is not called after Close returns, unless Close returned because its
// ctx ended before the output goroutines did.
type OutputSink interface {
	TerminalOutput(sessionID string, data []byte)
}

// Config holds what Start needs.
type Config struct {
	Launcher AgentLauncher
	Renderer mcpserver.Renderer
	// Inputs holds request_input calls. Close cancels every pending one and
	// closes Inputs for good, so each session needs its own NewInputs.
	Inputs *mcpserver.Inputs
	Output OutputSink
	// Status receives agent status changes (spec §4.4).
	Status StatusSink
	// Transcript receives admitted transcript paths from hook requests
	// (spec §4.6). Nil means the paths are ignored.
	Transcript TranscriptSink
	// InitialTranscript is the previously admitted path of a resumed conversation.
	InitialTranscript string
	// PermissionsChanged signals that the pending Bash decisions changed.
	PermissionsChanged func()
	// Dir is the agent's working directory. Empty means the app's directory.
	Dir string
	// Resume is passed to the launcher as LaunchConfig.Resume.
	Resume string
	Fork   bool
	// Model is an optional Claude model alias for this launch.
	Model string
	// Effort is the optional reasoning level for this launch.
	Effort         string
	PermissionMode string
	// AddDir is passed as LaunchConfig.AddDir.
	AddDir string
	// FastMode overrides fast mode in this launch's temporary Claude settings.
	FastMode *bool
	// EnabledMCPServers and DisabledMCPServers are the user's decisions for
	// the .mcp.json servers, passed as enabledMcpjsonServers and
	// disabledMcpjsonServers (spec §4.2.2).
	EnabledMCPServers  []string
	DisabledMCPServers []string
	// Cols and Rows are the initial terminal size. If either is zero, the
	// size is 80x24.
	Cols, Rows uint16
	// KillTimeout is the wait between SIGTERM and SIGKILL. Zero means
	// DefaultKillTimeout.
	KillTimeout time.Duration
}

func (c Config) validate() error {
	switch {
	case c.Launcher == nil:
		return fmt.Errorf("%w: launcher is nil", ErrInvalidConfig)
	case c.Renderer == nil:
		return fmt.Errorf("%w: renderer is nil", ErrInvalidConfig)
	case c.Inputs == nil:
		return fmt.Errorf("%w: inputs is nil", ErrInvalidConfig)
	case c.Output == nil:
		return fmt.Errorf("%w: output is nil", ErrInvalidConfig)
	case c.Status == nil:
		return fmt.Errorf("%w: status is nil", ErrInvalidConfig)
	}
	return nil
}

// Session is one running agent with its MCP server and PTY. Create it with
// Start and end it with Close.
type Session struct {
	id          string
	inputs      *mcpserver.Inputs
	killTimeout time.Duration
	status      *statusReporter
	// configPath and settingsPath are the temporary MCP config and hook
	// settings files. Shutdown removes both.
	configPath   string
	settingsPath string
	srv          *http.Server
	requests     *requestTracker
	cmd          *exec.Cmd
	tty          terminal

	closed atomic.Bool

	procWG  sync.WaitGroup
	exited  chan struct{} // closed after the agent is reaped
	exitErr error         // written before exited is closed

	serveWG  sync.WaitGroup
	serveErr error // written before serveWG is done

	ioWG    sync.WaitGroup
	readErr error // written before ioWG is done

	closeOnce sync.Once
	closeErr  error
}

// Start starts the MCP server, writes the MCP config file, and runs the agent
// in a new PTY (spec §4.2). On failure it undoes what it started.
func Start(cfg Config) (*Session, error) {
	if err := cfg.validate(); err != nil {
		return nil, err
	}
	id, err := randomHex(sessionIDBytes)
	if err != nil {
		return nil, err
	}
	token, err := randomHex(tokenBytes)
	if err != nil {
		return nil, err
	}
	h, err := mcpserver.NewHandler(token, cfg.Renderer, cfg.Inputs)
	if err != nil {
		return nil, fmt.Errorf("create mcp handler: %w", err)
	}
	var lc net.ListenConfig
	ln, err := lc.Listen(context.Background(), "tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("listen mcp: %w", err)
	}

	s := &Session{
		id:          id,
		inputs:      cfg.Inputs,
		killTimeout: cfg.KillTimeout,
		status: &statusReporter{
			sessionID:   id,
			sink:        cfg.Status,
			transcript:  newTranscriptReporter(id, cfg.Transcript, cfg.InitialTranscript),
			permissions: newPermissions(cfg.PermissionsChanged),
			bash:        bashChanges{dir: cfg.Dir},
		},
		exited: make(chan struct{}),
	}
	if s.killTimeout <= 0 {
		s.killTimeout = DefaultKillTimeout
	}
	s.startServer(ln, h, mcpserver.RequireToken(token, s.status))

	if err := s.startAgent(cfg, ln.Addr().String(), token); err != nil {
		s.abort()
		return nil, err
	}
	return s, nil
}

func (s *Session) startServer(ln net.Listener, mcpHandler, hookHandler http.Handler) {
	s.requests = newRequestTracker()
	mux := http.NewServeMux()
	mux.Handle("/mcp", s.requests.wrap(mcpHandler))
	mux.Handle(hookPathPrefix, s.requests.wrap(hookHandler))
	base, cancel := context.WithCancel(context.Background())
	s.srv = &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
		BaseContext:       func(net.Listener) context.Context { return base },
	}
	// Streaming responses never go idle on their own; cancelling their
	// context lets Shutdown finish.
	s.srv.RegisterOnShutdown(cancel)
	s.serveWG.Go(func() {
		defer cancel()
		if err := s.srv.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
			s.serveErr = err
		}
	})
}

func (s *Session) startAgent(cfg Config, addr, token string) error {
	base := "http://" + addr
	mcpCfg, err := MCPConfig(base + "/mcp")
	if err != nil {
		return err
	}
	if s.configPath, err = writeTempConfig("metamong-mcp-*.json", mcpCfg); err != nil {
		return err
	}
	statusline, err := statuslineCommand(base)
	if err != nil {
		return err
	}
	settings, err := hookSettings(base, cfg, statusline)
	if err != nil {
		return err
	}
	if s.settingsPath, err = writeTempConfig("metamong-hooks-*.json", settings); err != nil {
		return err
	}

	cmd, err := cfg.Launcher.Command(LaunchConfig{
		MCPConfigPath:  s.configPath,
		SettingsPath:   s.settingsPath,
		Token:          token,
		Dir:            cfg.Dir,
		Resume:         cfg.Resume,
		Fork:           cfg.Fork,
		Model:          cfg.Model,
		Effort:         cfg.Effort,
		PermissionMode: cfg.PermissionMode,
		AddDir:         cfg.AddDir,
	})
	if err != nil {
		return fmt.Errorf("build agent command: %w", err)
	}
	cols, rows := cfg.Cols, cfg.Rows
	if cols == 0 || rows == 0 {
		cols, rows = defaultCols, defaultRows
	}
	tty, err := startPTY(cmd, cols, rows)
	if err != nil {
		return fmt.Errorf("start agent: %w", err)
	}
	s.cmd, s.tty = cmd, tty

	s.procWG.Go(func() {
		s.exitErr = cmd.Wait()
		s.status.permissions.close()
		s.status.report(StatusExited, "", "")
		close(s.exited)
	})

	chunks := make(chan []byte)
	s.ioWG.Go(func() { s.readPTY(chunks) })
	s.ioWG.Go(func() {
		ticker := time.NewTicker(OutputInterval)
		defer ticker.Stop()
		BatchOutput(chunks, ticker.C, MaxOutputBatch, func(b []byte) { cfg.Output.TerminalOutput(s.id, b) })
	})
	return nil
}

// abort undoes a Start that failed before the agent ran.
func (s *Session) abort() {
	_ = s.srv.Close() // nothing is connected yet; Serve's result is in serveErr
	s.serveWG.Wait()
	for _, p := range []string{s.configPath, s.settingsPath} {
		if p != "" {
			_ = os.Remove(p) // best effort; Start already returns the cause
		}
	}
}

func (s *Session) readPTY(out chan<- []byte) {
	defer close(out)
	buf := make([]byte, readChunkSize)
	for {
		n, err := s.tty.Read(buf)
		if n > 0 {
			out <- bytes.Clone(buf[:n])
		}
		if err != nil {
			if !isPTYEnd(err) {
				s.readErr = fmt.Errorf("read pty: %w", err)
			}
			return
		}
	}
}

// isPTYEnd reports whether a PTY read error means the PTY closed normally.
// macOS returns EIO once the agent side is gone.
func isPTYEnd(err error) bool {
	return errors.Is(err, io.EOF) || errors.Is(err, syscall.EIO) || errors.Is(err, os.ErrClosed)
}

// ID returns the session ID. Terminal output carries it.
func (s *Session) ID() string { return s.id }

// Write sends user input to the agent's terminal.
func (s *Session) Write(p []byte) error {
	if s.closed.Load() {
		return ErrClosed
	}
	if _, err := s.tty.Write(p); err != nil {
		if errors.Is(err, os.ErrClosed) {
			return ErrClosed
		}
		return fmt.Errorf("write pty: %w", err)
	}
	return nil
}

// Resize changes the terminal size the agent sees.
func (s *Session) Resize(cols, rows uint16) error {
	if s.closed.Load() {
		return ErrClosed
	}
	if err := s.tty.Resize(cols, rows); err != nil {
		if errors.Is(err, os.ErrClosed) {
			return ErrClosed
		}
		return fmt.Errorf("resize pty: %w", err)
	}
	return nil
}

// Exited is closed when the agent process has ended, by itself or by Close.
func (s *Session) Exited() <-chan struct{} { return s.exited }

// ExitErr returns the agent's exit error once Exited is closed, and nil
// before that.
func (s *Session) ExitErr() error {
	select {
	case <-s.exited:
		return s.exitErr
	default:
		return nil
	}
}

// Close ends the session in the order of spec §4.3: stop the agent, cancel
// pending request_input calls, close the PTY, shut down the MCP server, and
// delete the config file. Later calls wait for the first call to finish,
// ignoring their own ctx, and return its result.
func (s *Session) Close(ctx context.Context) error {
	s.closeOnce.Do(func() { s.closeErr = s.shutdown(ctx) })
	return s.closeErr
}

func (s *Session) shutdown(ctx context.Context) error {
	s.closed.Store(true)
	s.status.permissions.close()
	var errs []error

	if err := s.stopAgent(ctx); err != nil {
		// The agent could not be signalled, or ctx ended before it was
		// reaped. Its wait goroutine ends when it is; Close does not block
		// past ctx for it.
		errs = append(errs, err)
	} else {
		s.procWG.Wait()
	}
	s.inputs.CancelAll()

	if err := s.tty.Close(); err != nil {
		errs = append(errs, fmt.Errorf("close pty: %w", err))
	}
	if err := waitGroup(ctx, &s.ioWG); err != nil {
		errs = append(errs, fmt.Errorf("wait pty output: %w", err))
	} else if s.readErr != nil {
		errs = append(errs, s.readErr)
	}

	// Let tool calls ended by CancelAll write their results before Shutdown
	// cancels the open streams.
	if err := s.requests.wait(ctx); err != nil {
		errs = append(errs, fmt.Errorf("wait mcp requests: %w", err))
	}
	if err := s.srv.Shutdown(ctx); err != nil {
		_ = s.srv.Close() // force after the deadline; the Shutdown error is reported
		errs = append(errs, fmt.Errorf("shut down mcp server: %w", err))
	}
	s.serveWG.Wait()
	if s.serveErr != nil {
		errs = append(errs, fmt.Errorf("serve mcp: %w", s.serveErr))
	}

	if err := os.Remove(s.configPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		errs = append(errs, fmt.Errorf("remove mcp config: %w", err))
	}
	if err := os.Remove(s.settingsPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		errs = append(errs, fmt.Errorf("remove hook settings: %w", err))
	}
	return errors.Join(errs...)
}

// stopAgent sends SIGTERM to the agent's process group and waits until the
// whole group is gone. The group also holds processes the agent started, and
// they can outlive the agent, so the wait is on the group, not only on the
// agent. Whatever is left after killTimeout gets SIGKILL.
func (s *Session) stopAgent(ctx context.Context) error {
	pgid := s.cmd.Process.Pid
	if err := signalGroup(pgid, syscall.SIGTERM); err != nil {
		return fmt.Errorf("signal agent: %w", err)
	}
	timer := time.NewTimer(s.killTimeout)
	defer timer.Stop()
	if !awaitGroupExit(ctx, pgid, timer.C) {
		if err := signalGroup(pgid, syscall.SIGKILL); err != nil {
			return fmt.Errorf("kill agent: %w", err)
		}
		if !awaitGroupExit(ctx, pgid, nil) {
			return fmt.Errorf("wait agent group: %w", ctx.Err())
		}
	}
	select {
	case <-s.exited:
		return nil
	case <-ctx.Done():
		return fmt.Errorf("wait agent: %w", ctx.Err())
	}
}

// groupPollInterval is how often awaitGroupExit checks the process group.
const groupPollInterval = 10 * time.Millisecond

// awaitGroupExit reports whether process group pgid became empty before
// deadline or ctx ended. The kernel gives no event for an empty group, so it
// polls.
func awaitGroupExit(ctx context.Context, pgid int, deadline <-chan time.Time) bool {
	tick := time.NewTicker(groupPollInterval)
	defer tick.Stop()
	for groupAlive(pgid) {
		select {
		case <-tick.C:
		case <-deadline:
			return false
		case <-ctx.Done():
			return false
		}
	}
	return true
}

// groupAlive reports whether any process is left in group pgid. EPERM means
// a member exists that this process may not signal.
func groupAlive(pgid int) bool {
	err := syscall.Kill(-pgid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

// signalGroup signals every process in group pgid. A group that no longer
// exists is not an error.
func signalGroup(pgid int, sig syscall.Signal) error {
	if err := syscall.Kill(-pgid, sig); err != nil && !errors.Is(err, syscall.ESRCH) {
		return err
	}
	return nil
}

// waitGroup waits for wg or ctx, whichever ends first.
func waitGroup(ctx context.Context, wg *sync.WaitGroup) error {
	done := make(chan struct{})
	go func() {
		// Ends when wg does. If ctx ends first this goroutine outlives the
		// call, but wg's goroutines are already stuck at that point.
		wg.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// writeTempConfig writes b to a new temporary file named by pattern (as in
// os.CreateTemp) and returns its path. The file has mode 0600.
func writeTempConfig(pattern string, b []byte) (string, error) {
	f, err := os.CreateTemp("", pattern)
	if err != nil {
		return "", fmt.Errorf("create %s: %w", pattern, err)
	}
	_, werr := f.Write(b)
	if err := errors.Join(werr, f.Close()); err != nil {
		_ = os.Remove(f.Name()) // best effort; the write error is returned
		return "", fmt.Errorf("write %s: %w", pattern, err)
	}
	return f.Name(), nil
}

func randomHex(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("read random: %w", err)
	}
	return hex.EncodeToString(b), nil
}

// requestTracker counts MCP requests that carry a call (every method except
// GET). A GET is the standalone event stream, which stays open until
// shutdown, so it is not counted.
type requestTracker struct {
	mu   sync.Mutex
	n    int
	idle chan struct{} // closed when n drops to zero
}

func newRequestTracker() *requestTracker {
	return &requestTracker{idle: make(chan struct{})}
}

func (t *requestTracker) wrap(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			h.ServeHTTP(w, r)
			return
		}
		t.mu.Lock()
		t.n++
		t.mu.Unlock()
		defer t.done()
		h.ServeHTTP(w, r)
	})
}

func (t *requestTracker) done() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.n--
	if t.n == 0 {
		close(t.idle)
		t.idle = make(chan struct{})
	}
}

// wait returns when no counted request runs, or when ctx ends.
func (t *requestTracker) wait(ctx context.Context) error {
	for {
		t.mu.Lock()
		n, idle := t.n, t.idle
		t.mu.Unlock()
		if n == 0 {
			return nil
		}
		select {
		case <-idle:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}
