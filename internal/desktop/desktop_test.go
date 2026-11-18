package desktop_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/doodlincorp/metamong/internal/canvas"
	"github.com/doodlincorp/metamong/internal/desktop"
	"github.com/doodlincorp/metamong/internal/mcpserver"
	"github.com/doodlincorp/metamong/internal/session"
	"github.com/doodlincorp/metamong/internal/surface"
)

type event struct {
	name string
	data any
}

// emitter records events like the Wails event manager would send them.
type emitter struct {
	mu   sync.Mutex
	seen []event
	more chan struct{}
}

func newEmitter() *emitter {
	return &emitter{more: make(chan struct{}, 1)}
}

func (e *emitter) Emit(name string, data ...any) bool {
	var d any
	if len(data) == 1 {
		d = data[0]
	}
	e.mu.Lock()
	e.seen = append(e.seen, event{name: name, data: d})
	e.mu.Unlock()
	select {
	case e.more <- struct{}{}:
	default:
	}
	return false
}

func (e *emitter) events() []event {
	e.mu.Lock()
	defer e.mu.Unlock()
	return append([]event(nil), e.seen...)
}

// waitFor waits until an event satisfies match and returns it.
func (e *emitter) waitFor(t *testing.T, what string, match func(event) bool) event {
	t.Helper()
	deadline := time.After(10 * time.Second)
	for {
		for _, ev := range e.events() {
			if match(ev) {
				return ev
			}
		}
		select {
		case <-e.more:
		case <-deadline:
			t.Fatalf("no %s event; got %v", what, e.events())
			return event{}
		}
	}
}

// terminalText waits until the decoded terminal output contains want.
func (e *emitter) terminalText(t *testing.T, want string) {
	t.Helper()
	e.waitFor(t, "terminal:output with "+want, func(event) bool {
		var b strings.Builder
		for _, ev := range e.events() {
			if ev.name != desktop.EventTerminalOutput {
				continue
			}
			out, ok := ev.data.(desktop.TerminalOutput)
			if !ok {
				t.Fatalf("terminal:output data = %T, want desktop.TerminalOutput", ev.data)
			}
			raw, err := base64.StdEncoding.DecodeString(out.Data)
			if err != nil {
				t.Fatalf("terminal:output data is not base64: %v", err)
			}
			b.Write(raw)
		}
		return strings.Contains(b.String(), want)
	})
}

// launcher runs a shell in place of the agent. Real claude is never started
// (spec D15).
type launcher struct {
	script string
	// gate, when set, holds Command until it is closed. entered is closed
	// when Command is first called.
	gate    chan struct{}
	entered chan struct{}

	mu    sync.Mutex
	calls int
	got   session.LaunchConfig
}

func (l *launcher) Command(c session.LaunchConfig) (*exec.Cmd, error) {
	l.mu.Lock()
	l.calls++
	l.got = c
	l.mu.Unlock()
	if l.gate != nil {
		close(l.entered)
		<-l.gate
	}
	cmd := exec.CommandContext(context.Background(), "/bin/sh", "-c", l.script)
	cmd.Dir = c.Dir
	return cmd, nil
}

func (l *launcher) launched() (session.LaunchConfig, int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.got, l.calls
}

type env struct {
	emit     *emitter
	launcher *launcher
	ctrl     *desktop.Controller
}

func newEnv(t *testing.T, script string) *env {
	t.Helper()
	e := &env{emit: newEmitter(), launcher: &launcher{script: script}}
	e.ctrl = desktop.NewController(e.launcher, canvas.NewRenderer(surface.NewStore(), e.emit), e.emit)
	t.Cleanup(func() {
		if err := e.ctrl.Close(closeCtx(t)); err != nil {
			t.Errorf("Close() error = %v", err)
		}
	})
	return e
}

// gated makes the launcher hold Start inside Command until release is called.
func (e *env) gated() (entered <-chan struct{}, release func()) {
	e.launcher.gate = make(chan struct{})
	e.launcher.entered = make(chan struct{})
	return e.launcher.entered, sync.OnceFunc(func() { close(e.launcher.gate) })
}

// startAsync runs Start in a goroutine and returns its result channel.
func (e *env) startAsync(t *testing.T) <-chan error {
	t.Helper()
	done := make(chan error, 1)
	dir := t.TempDir()
	go func() { done <- e.ctrl.Start(dir) }()
	return done
}

func wait[T any](t *testing.T, what string, ch <-chan T) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(10 * time.Second):
		t.Fatalf("timed out waiting for %s", what)
		var zero T
		return zero
	}
}

func (e *env) waitExited(t *testing.T) {
	t.Helper()
	e.emit.waitFor(t, "agent:status exited", func(ev event) bool {
		st, ok := ev.data.(desktop.AgentStatus)
		return ev.name == desktop.EventAgentStatus && ok &&
			st.Status == session.StatusExited && st.SessionID != ""
	})
}

func closeCtx(t *testing.T) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	return ctx
}

func TestController_Start_RunsAgentInDirAndStreamsOutput(t *testing.T) {
	e := newEnv(t, "echo ready; exec cat")
	dir := t.TempDir()

	if err := e.ctrl.Start(dir); err != nil {
		t.Fatalf("Start() error = %v", err)
	}
	if got, _ := e.launcher.launched(); got.Dir != dir {
		t.Errorf("agent dir = %q, want %q", got.Dir, dir)
	}
	e.emit.terminalText(t, "ready")
	if err := e.ctrl.Terminal().Write("hello\n"); err != nil {
		t.Fatalf("Write() error = %v", err)
	}
	e.emit.terminalText(t, "hello")

	for _, ev := range e.emit.events() {
		if out, ok := ev.data.(desktop.TerminalOutput); ok && out.SessionID == "" {
			t.Errorf("terminal:output without session_id: %+v", out)
		}
	}
}

func TestTerminal_Write_FailsWithoutSession(t *testing.T) {
	e := newEnv(t, "exec cat")

	if err := e.ctrl.Terminal().Write("x"); !errors.Is(err, desktop.ErrNoSession) {
		t.Errorf("Write() before Start error = %v, want ErrNoSession", err)
	}
}

func TestTerminal_Resize_BeforeStartSetsFirstSize(t *testing.T) {
	e := newEnv(t, "stty size; exec cat")

	if err := e.ctrl.Terminal().Resize(100, 30); err != nil {
		t.Fatalf("Resize() before Start error = %v", err)
	}
	if err := e.ctrl.Start(t.TempDir()); err != nil {
		t.Fatalf("Start() error = %v", err)
	}
	e.emit.terminalText(t, "30 100")
}

func TestTerminal_Resize_ChangesSessionSize(t *testing.T) {
	e := newEnv(t, "echo ready; read _; stty size; exec cat")
	if err := e.ctrl.Start(t.TempDir()); err != nil {
		t.Fatalf("Start() error = %v", err)
	}
	e.emit.terminalText(t, "ready")

	if err := e.ctrl.Terminal().Resize(120, 40); err != nil {
		t.Fatalf("Resize() error = %v", err)
	}
	if err := e.ctrl.Terminal().Write("\n"); err != nil {
		t.Fatal(err)
	}
	e.emit.terminalText(t, "40 120")
}

func TestTerminal_Resize_DuringStartAppliesAfterStart(t *testing.T) {
	e := newEnv(t, "echo ready; read _; stty size; exec cat")
	entered, release := e.gated()
	defer release()
	started := e.startAsync(t)
	wait(t, "agent launch", entered)

	if err := e.ctrl.Terminal().Resize(120, 40); err != nil {
		t.Fatalf("Resize() during Start error = %v", err)
	}
	release()
	if err := wait(t, "Start", started); err != nil {
		t.Fatalf("Start() error = %v", err)
	}
	e.emit.terminalText(t, "ready")
	if err := e.ctrl.Terminal().Write("\n"); err != nil {
		t.Fatal(err)
	}
	e.emit.terminalText(t, "40 120")
}

func TestTerminal_Resize_RejectsOutOfRange(t *testing.T) {
	e := newEnv(t, "stty size; exec cat")
	if err := e.ctrl.Terminal().Resize(100, 30); err != nil {
		t.Fatalf("Resize(100, 30) error = %v", err)
	}

	for _, size := range [][2]int{{0, 24}, {80, 0}, {-1, 24}, {65536, 24}, {80, 65536}} {
		if err := e.ctrl.Terminal().Resize(size[0], size[1]); !errors.Is(err, desktop.ErrInvalidSize) {
			t.Errorf("Resize(%d, %d) error = %v, want ErrInvalidSize", size[0], size[1], err)
		}
	}
	// A rejected size does not replace the last good one.
	if err := e.ctrl.Start(t.TempDir()); err != nil {
		t.Fatalf("Start() error = %v", err)
	}
	e.emit.terminalText(t, "30 100")
}

func TestController_Start_OnlyOnce(t *testing.T) {
	e := newEnv(t, "exec cat")
	if err := e.ctrl.Start(t.TempDir()); err != nil {
		t.Fatalf("Start() error = %v", err)
	}

	if err := e.ctrl.Start(t.TempDir()); !errors.Is(err, desktop.ErrAlreadyStarted) {
		t.Errorf("second Start() error = %v, want ErrAlreadyStarted", err)
	}
	if _, calls := e.launcher.launched(); calls != 1 {
		t.Errorf("agent launched %d times, want 1", calls)
	}
}

func TestController_Start_AfterCloseDoesNotLaunch(t *testing.T) {
	e := newEnv(t, "exec cat")
	if err := e.ctrl.Close(closeCtx(t)); err != nil {
		t.Fatalf("Close() before Start error = %v", err)
	}

	if err := e.ctrl.Start(t.TempDir()); !errors.Is(err, desktop.ErrClosed) {
		t.Errorf("Start() after Close error = %v, want ErrClosed", err)
	}
	if _, calls := e.launcher.launched(); calls != 0 {
		t.Errorf("agent launched %d times after Close, want 0", calls)
	}
}

func TestController_Close_StopsAgentAndReportsExited(t *testing.T) {
	e := newEnv(t, "echo ready; exec cat")
	if err := e.ctrl.Start(t.TempDir()); err != nil {
		t.Fatalf("Start() error = %v", err)
	}
	e.emit.terminalText(t, "ready")
	cfg, _ := e.launcher.launched()

	if err := e.ctrl.Close(closeCtx(t)); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
	e.waitExited(t)
	if _, err := os.Stat(cfg.MCPConfigPath); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("MCP config after Close: stat error = %v, want not exist", err)
	}
}

func TestController_Close_WaitsForRunningStart(t *testing.T) {
	e := newEnv(t, "exec cat")
	entered, release := e.gated()
	defer release()
	started := e.startAsync(t)
	wait(t, "agent launch", entered)

	closed := make(chan error, 1)
	go func() { closed <- e.ctrl.Close(closeCtx(t)) }()
	release()

	if err := wait(t, "Close", closed); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
	if err := wait(t, "Start", started); !errors.Is(err, desktop.ErrClosed) {
		t.Errorf("Start() during Close error = %v, want ErrClosed", err)
	}
	e.waitExited(t)
	cfg, _ := e.launcher.launched()
	if _, err := os.Stat(cfg.MCPConfigPath); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("MCP config after Close: stat error = %v, want not exist", err)
	}
}

func TestController_Close_TimedOutStartStopsItsSession(t *testing.T) {
	e := newEnv(t, "exec cat")
	entered, release := e.gated()
	defer release()
	started := e.startAsync(t)
	wait(t, "agent launch", entered)

	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if err := e.ctrl.Close(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Close() error = %v, want deadline exceeded", err)
	}
	release()

	if err := wait(t, "Start", started); !errors.Is(err, desktop.ErrClosed) {
		t.Errorf("Start() after Close error = %v, want ErrClosed", err)
	}
	e.waitExited(t)
	if err := e.ctrl.Terminal().Write("x"); !errors.Is(err, desktop.ErrNoSession) {
		t.Errorf("Write() after Close error = %v, want ErrNoSession", err)
	}
	cfg, _ := e.launcher.launched()
	if _, err := os.Stat(cfg.MCPConfigPath); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("MCP config after Close: stat error = %v, want not exist", err)
	}
}

func TestController_Form_WithoutSessionOrPendingRequest(t *testing.T) {
	e := newEnv(t, "exec cat")
	submit := desktop.FormSubmit{SurfaceID: "deploy", Revision: 1, Values: map[string]any{}}
	cancel := desktop.FormCancel{SurfaceID: "deploy", Revision: 1}

	if err := e.ctrl.Submit(submit); !errors.Is(err, desktop.ErrNoSession) {
		t.Errorf("Submit() before Start error = %v, want ErrNoSession", err)
	}
	if err := e.ctrl.Cancel(cancel); !errors.Is(err, desktop.ErrNoSession) {
		t.Errorf("Cancel() before Start error = %v, want ErrNoSession", err)
	}

	if err := e.ctrl.Start(t.TempDir()); err != nil {
		t.Fatalf("Start() error = %v", err)
	}
	if err := e.ctrl.Submit(submit); !errors.Is(err, mcpserver.ErrNoPendingInput) {
		t.Errorf("Submit() without request error = %v, want ErrNoPendingInput", err)
	}
	if err := e.ctrl.Cancel(cancel); !errors.Is(err, mcpserver.ErrNoPendingInput) {
		t.Errorf("Cancel() without request error = %v, want ErrNoPendingInput", err)
	}
}

func TestController_Form_EndsRequestInput(t *testing.T) {
	tests := []struct {
		name       string
		end        func(c *desktop.Controller, id string, rev uint64) error
		wantStatus mcpserver.InputStatus
		wantValues map[string]any
	}{
		{
			name: "submit",
			end: func(c *desktop.Controller, id string, rev uint64) error {
				return c.Submit(desktop.FormSubmit{SurfaceID: id, Revision: rev, Values: map[string]any{"env": "prod"}})
			},
			wantStatus: mcpserver.InputSubmitted,
			wantValues: map[string]any{"env": "prod"},
		},
		{
			name: "cancel",
			end: func(c *desktop.Controller, id string, rev uint64) error {
				return c.Cancel(desktop.FormCancel{SurfaceID: id, Revision: rev})
			},
			wantStatus: mcpserver.InputCancelled,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t, "exec cat")
			if err := e.ctrl.Start(t.TempDir()); err != nil {
				t.Fatalf("Start() error = %v", err)
			}
			done := requestInput(t, e.connect(t))
			form := e.emit.waitFor(t, "surface:changed", func(ev event) bool {
				return ev.name == canvas.EventSurfaceChanged
			}).data.(surface.Surface)

			if err := tt.end(e.ctrl, form.ID, form.Revision); err != nil {
				t.Fatalf("ending the form error = %v", err)
			}
			status, values := inputResult(t, done)
			if status != tt.wantStatus {
				t.Errorf("result status = %q, want %q", status, tt.wantStatus)
			}
			if tt.wantValues != nil && values["env"] != tt.wantValues["env"] {
				t.Errorf("result values = %v, want %v", values, tt.wantValues)
			}
			e.emit.waitFor(t, "input:closed", func(ev event) bool {
				c, ok := ev.data.(mcpserver.InputClosed)
				return ev.name == desktop.EventInputClosed && ok &&
					c == mcpserver.InputClosed{SurfaceID: form.ID, Revision: form.Revision, Status: tt.wantStatus}
			})
		})
	}
}

// requestInput calls request_input in the background and returns where its
// result arrives.
func requestInput(t *testing.T, cs *mcp.ClientSession) <-chan *mcp.CallToolResult {
	t.Helper()
	done := make(chan *mcp.CallToolResult, 1)
	go func() {
		res, err := cs.CallTool(t.Context(), &mcp.CallToolParams{Name: "request_input", Arguments: map[string]any{
			"surface_id": "deploy",
			"title":      "Deploy",
			"payload":    []any{map[string]any{"version": "1.0"}},
		}})
		if err != nil {
			t.Errorf("CallTool() error = %v", err)
		}
		done <- res
	}()
	return done
}

// inputResult waits for the request_input result and decodes it.
func inputResult(t *testing.T, done <-chan *mcp.CallToolResult) (mcpserver.InputStatus, map[string]any) {
	t.Helper()
	var res *mcp.CallToolResult
	select {
	case res = <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("request_input did not return")
	}
	if res == nil || res.IsError {
		t.Fatalf("request_input result = %+v, want success", res)
	}
	var got struct {
		Status mcpserver.InputStatus `json:"status"`
		Values map[string]any        `json:"values"`
	}
	raw, err := json.Marshal(res.StructuredContent)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatalf("structured content %s: %v", raw, err)
	}
	return got.Status, got.Values
}

type bearer struct {
	token string
	next  http.RoundTripper
}

func (b bearer) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.token)
	return b.next.RoundTrip(r)
}

// connect opens an MCP client to the session server with the config and
// token the agent was given.
func (e *env) connect(t *testing.T) *mcp.ClientSession {
	t.Helper()
	cfg, _ := e.launcher.launched()
	raw, err := os.ReadFile(cfg.MCPConfigPath)
	if err != nil {
		t.Fatalf("read MCP config: %v", err)
	}
	// The keys follow Claude Code's config format, not this repo's JSON style.
	var servers map[string]map[string]struct {
		URL string `json:"url"`
	}
	if err := json.Unmarshal(raw, &servers); err != nil {
		t.Fatalf("MCP config %s: %v", raw, err)
	}
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "0"}, nil)
	cs, err := client.Connect(t.Context(), &mcp.StreamableClientTransport{
		Endpoint:             servers["mcpServers"][mcpserver.ServerName].URL,
		HTTPClient:           &http.Client{Transport: bearer{token: cfg.Token, next: http.DefaultTransport}},
		MaxRetries:           -1,
		DisableStandaloneSSE: true,
	}, nil)
	if err != nil {
		t.Fatalf("Connect() error = %v", err)
	}
	t.Cleanup(func() { _ = cs.Close() })
	return cs
}
