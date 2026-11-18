package session_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/creack/pty"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/doodlincorp/metamong/internal/mcpserver"
	"github.com/doodlincorp/metamong/internal/session"
	"github.com/doodlincorp/metamong/internal/surface"
)

const fakeAgentEnv = "METAMONG_FAKE_AGENT"

// TestMain lets the test binary act as the agent: fakeLauncher re-runs it with
// fakeAgentEnv set. Real claude is never started (spec D15).
func TestMain(m *testing.M) {
	if mode := os.Getenv(fakeAgentEnv); mode != "" {
		runFakeAgent(mode)
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func postWithoutToken(t *testing.T, url string) (*http.Response, error) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, url, strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	return http.DefaultClient.Do(req)
}

// runFakeAgent is a line-based stand-in for an interactive agent on the PTY.
// Mode "stubborn" ignores SIGTERM and SIGHUP, so only a kill stops it.
// Mode "parent" starts a "hold" child in the agent's process group, prints the
// child's PID, and then acts like "echo". Mode "hold" ignores SIGTERM and
// SIGHUP and never ends by itself, like a tool process the agent started.
func runFakeAgent(mode string) {
	switch mode {
	case "stubborn":
		signal.Ignore(syscall.SIGTERM, syscall.SIGHUP)
	case "parent":
		startHoldChild()
	case "hold":
		signal.Ignore(syscall.SIGTERM, syscall.SIGHUP)
		fmt.Fprintln(os.Stdout, "hold ready")
		wake := make(chan os.Signal, 1)
		signal.Notify(wake, syscall.SIGUSR1) // never sent; keeps the runtime from reporting a deadlock
		<-wake
		return
	}
	fmt.Fprintln(os.Stdout, "agent ready")
	sc := bufio.NewScanner(os.Stdin)
	for sc.Scan() {
		switch line := strings.TrimSpace(sc.Text()); line {
		case "size":
			rows, cols, err := pty.Getsize(os.Stdin)
			fmt.Fprintf(os.Stdout, "size=%dx%d err=%v\n", cols, rows, err)
		case "exit":
			fmt.Fprintln(os.Stdout, "agent bye")
			return
		default:
			fmt.Fprintf(os.Stdout, "echo:%s\n", line)
		}
	}
}

func startHoldChild() {
	// Not waited for: the session must stop it through the process group.
	child := exec.CommandContext(context.Background(), os.Args[0])
	child.Env = append(os.Environ(), fakeAgentEnv+"=hold")
	child.Stdout = os.Stdout
	if err := child.Start(); err != nil {
		fmt.Fprintf(os.Stdout, "child error: %v\n", err)
		return
	}
	fmt.Fprintf(os.Stdout, "child=%d\n", child.Process.Pid)
}

type fakeLauncher struct {
	mode string
	err  error

	mu  sync.Mutex
	got session.LaunchConfig
}

func (f *fakeLauncher) Command(c session.LaunchConfig) (*exec.Cmd, error) {
	f.mu.Lock()
	f.got = c
	f.mu.Unlock()
	if f.err != nil {
		return nil, f.err
	}
	// The PTY owns the agent's lifetime; the session stops it by signal.
	cmd := exec.CommandContext(context.Background(), os.Args[0])
	cmd.Env = append(os.Environ(), fakeAgentEnv+"="+f.mode, session.TokenEnv+"="+c.Token)
	cmd.Dir = c.Dir
	return cmd, nil
}

func (f *fakeLauncher) launched() session.LaunchConfig {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.got
}

type outputSink struct {
	changed chan struct{}

	mu  sync.Mutex
	buf bytes.Buffer
	ids map[string]bool
}

func newOutputSink() *outputSink {
	return &outputSink{changed: make(chan struct{}, 1), ids: map[string]bool{}}
}

func (s *outputSink) TerminalOutput(sessionID string, data []byte) {
	s.mu.Lock()
	s.buf.Write(data)
	s.ids[sessionID] = true
	s.mu.Unlock()
	select {
	case s.changed <- struct{}{}:
	default:
	}
}

func (s *outputSink) text() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.String()
}

func (s *outputSink) sessionIDs() map[string]bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := map[string]bool{}
	for k := range s.ids {
		out[k] = true
	}
	return out
}

func (s *outputSink) waitFor(t *testing.T, want string) {
	t.Helper()
	timeout := time.After(10 * time.Second)
	for !strings.Contains(s.text(), want) {
		select {
		case <-s.changed:
		case <-timeout:
			t.Fatalf("terminal output = %q, want it to contain %q", s.text(), want)
		}
	}
}

// signalRenderer stores nothing; it numbers renders and reports each one.
type signalRenderer struct {
	rendered chan string

	mu  sync.Mutex
	rev uint64
}

func (r *signalRenderer) Render(s surface.Surface) (surface.Surface, surface.Status, error) {
	r.mu.Lock()
	r.rev++
	s.Revision = r.rev
	r.mu.Unlock()
	r.rendered <- s.ID
	return s, surface.StatusCreated, nil
}

type sessionEnv struct {
	launcher *fakeLauncher
	renderer *signalRenderer
	inputs   *mcpserver.Inputs
	output   *outputSink
	status   *statusSink
	sess     *session.Session
}

func startSession(t *testing.T, mode string, opts ...func(*session.Config)) *sessionEnv {
	t.Helper()
	env := &sessionEnv{
		launcher: &fakeLauncher{mode: mode},
		renderer: &signalRenderer{rendered: make(chan string, 8)},
		inputs:   mcpserver.NewInputs(nil),
		output:   newOutputSink(),
		status:   newStatusSink(),
	}
	cfg := session.Config{
		Launcher: env.launcher,
		Renderer: env.renderer,
		Inputs:   env.inputs,
		Output:   env.output,
		Status:   env.status,
		Dir:      t.TempDir(),
		Cols:     80,
		Rows:     24,
	}
	for _, o := range opts {
		o(&cfg)
	}
	s, err := session.Start(cfg)
	if err != nil {
		t.Fatalf("Start() error = %v", err)
	}
	env.sess = s
	t.Cleanup(func() {
		if err := s.Close(closeCtx(t)); err != nil {
			t.Errorf("cleanup Close() error = %v", err)
		}
	})
	return env
}

func closeCtx(t *testing.T) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	return ctx
}

// mcpURL reads the server URL from the config file the agent was given.
func (e *sessionEnv) mcpURL(t *testing.T) string {
	t.Helper()
	raw, err := os.ReadFile(e.launcher.launched().MCPConfigPath)
	if err != nil {
		t.Fatalf("read MCP config: %v", err)
	}
	// The keys follow Claude Code's config format, not this repo's JSON style.
	var cfg map[string]map[string]struct {
		URL string `json:"url"`
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatalf("MCP config %s: %v", raw, err)
	}
	return cfg["mcpServers"][mcpserver.ServerName].URL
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

func (e *sessionEnv) connect(t *testing.T) *mcp.ClientSession {
	t.Helper()
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "0"}, nil)
	cs, err := client.Connect(context.Background(), &mcp.StreamableClientTransport{
		Endpoint:   e.mcpURL(t),
		HTTPClient: &http.Client{Transport: bearer{token: e.launcher.launched().Token, next: http.DefaultTransport}},
		MaxRetries: -1,
		// The standalone stream ends at Close and, with no retries, fails
		// calls still in flight on the client side. Tests check the results
		// the server sends, so they do not open it.
		DisableStandaloneSSE: true,
	}, nil)
	if err != nil {
		t.Fatalf("Connect() error = %v", err)
	}
	t.Cleanup(func() { _ = cs.Close() })
	return cs
}

func waitExited(t *testing.T, s *session.Session) {
	t.Helper()
	select {
	case <-s.Exited():
	case <-time.After(10 * time.Second):
		t.Fatal("agent did not exit")
	}
}

func TestSession_Start_StreamsAgentOutputAndTakesInput(t *testing.T) {
	env := startSession(t, "echo")
	env.output.waitFor(t, "agent ready")

	if err := env.sess.Write([]byte("hello\n")); err != nil {
		t.Fatalf("Write() error = %v", err)
	}
	env.output.waitFor(t, "echo:hello")

	if ids := env.output.sessionIDs(); len(ids) != 1 || !ids[env.sess.ID()] || env.sess.ID() == "" {
		t.Errorf("output session IDs = %v, want only %q", ids, env.sess.ID())
	}
}

func TestSession_Resize_ChangesTerminalSize(t *testing.T) {
	env := startSession(t, "echo")
	env.output.waitFor(t, "agent ready")

	if err := env.sess.Write([]byte("size\n")); err != nil {
		t.Fatal(err)
	}
	env.output.waitFor(t, "size=80x24 err=<nil>")

	if err := env.sess.Resize(132, 40); err != nil {
		t.Fatalf("Resize() error = %v", err)
	}
	if err := env.sess.Write([]byte("size\n")); err != nil {
		t.Fatal(err)
	}
	env.output.waitFor(t, "size=132x40 err=<nil>")
}

func TestSession_Start_PassesResumeToLauncher(t *testing.T) {
	env := startSession(t, "echo", func(c *session.Config) { c.Resume = "0b6f2c8e-1d2a-4f3b-9c4d-5e6f7a8b9c0d" })
	if got := env.launcher.launched().Resume; got != "0b6f2c8e-1d2a-4f3b-9c4d-5e6f7a8b9c0d" {
		t.Errorf("LaunchConfig.Resume = %q, want the Config.Resume value", got)
	}
}

func TestSession_Start_GivesTokenOnlyThroughEnv(t *testing.T) {
	env := startSession(t, "echo")
	launched := env.launcher.launched()

	if len(launched.Token) < 64 {
		t.Errorf("token length = %d, want at least 64 hex chars (32 bytes)", len(launched.Token))
	}
	info, err := os.Stat(launched.MCPConfigPath)
	if err != nil {
		t.Fatalf("stat MCP config: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Errorf("MCP config mode = %o, want 600", perm)
	}
	raw, err := os.ReadFile(launched.MCPConfigPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), launched.Token) {
		t.Error("MCP config file contains the token value")
	}
	if !strings.Contains(string(raw), "${METAMONG_MCP_TOKEN}") {
		t.Errorf("MCP config = %s, want the ${METAMONG_MCP_TOKEN} reference", raw)
	}
}

func TestSession_Start_ServesMCPOnLoopbackWithToken(t *testing.T) {
	env := startSession(t, "echo")

	u, err := url.Parse(env.mcpURL(t))
	if err != nil {
		t.Fatal(err)
	}
	if u.Hostname() != "127.0.0.1" || u.Path != "/mcp" {
		t.Errorf("MCP URL = %s, want http://127.0.0.1:<port>/mcp", u)
	}

	res, err := env.connect(t).ListTools(context.Background(), nil)
	if err != nil {
		t.Fatalf("ListTools() error = %v", err)
	}
	names := map[string]bool{}
	for _, tool := range res.Tools {
		names[tool.Name] = true
	}
	if !names["render_ui"] || !names["request_input"] {
		t.Errorf("ListTools() = %v, want render_ui and request_input", names)
	}

	resp, err := postWithoutToken(t, u.String())
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("request without token status = %d, want 401", resp.StatusCode)
	}
}

func TestSession_Close_StopsAgentAndCleansUp(t *testing.T) {
	env := startSession(t, "echo")
	env.output.waitFor(t, "agent ready")
	cs := env.connect(t)
	configPath := env.launcher.launched().MCPConfigPath
	mcpURL := env.mcpURL(t)

	done := make(chan *mcp.CallToolResult, 1)
	go func() {
		res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{
			Name:      "request_input",
			Arguments: map[string]any{"surface_id": "form", "payload": []any{map[string]any{"version": "1.0"}}},
		})
		if err != nil {
			t.Errorf("pending request_input error = %v, want cancelled result", err)
		}
		done <- res
	}()
	select {
	case <-env.renderer.rendered:
	case <-time.After(10 * time.Second):
		t.Fatal("request_input did not render")
	}

	if err := env.sess.Close(closeCtx(t)); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	waitExited(t, env.sess)
	select {
	case res := <-done:
		if res == nil {
			break
		}
		raw, _ := json.Marshal(res.StructuredContent)
		if !strings.Contains(string(raw), `"cancelled"`) {
			t.Errorf("pending request_input result = %s, want cancelled", raw)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("pending request_input did not end")
	}
	if _, err := os.Stat(configPath); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("MCP config after Close: stat error = %v, want not exist", err)
	}
	if err := env.sess.Write([]byte("x")); !errors.Is(err, session.ErrClosed) {
		t.Errorf("Write() after Close error = %v, want ErrClosed", err)
	}
	if err := env.sess.Resize(10, 10); !errors.Is(err, session.ErrClosed) {
		t.Errorf("Resize() after Close error = %v, want ErrClosed", err)
	}
	if resp, err := postWithoutToken(t, mcpURL); err == nil {
		_ = resp.Body.Close()
		t.Error("MCP server still accepts connections after Close")
	}
	if err := env.sess.Close(closeCtx(t)); err != nil {
		t.Errorf("second Close() error = %v, want nil", err)
	}
}

func TestSession_Close_KillsAgentThatIgnoresTerm(t *testing.T) {
	env := startSession(t, "stubborn", func(c *session.Config) { c.KillTimeout = 100 * time.Millisecond })
	env.output.waitFor(t, "agent ready")

	if err := env.sess.Close(closeCtx(t)); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
	waitExited(t, env.sess)
}

func TestSession_Close_KillsAgentChildThatIgnoresTerm(t *testing.T) {
	env := startSession(t, "parent", func(c *session.Config) { c.KillTimeout = 100 * time.Millisecond })
	env.output.waitFor(t, "hold ready")
	pid := childPID(t, env.output.text())
	t.Cleanup(func() { _ = syscall.Kill(pid, syscall.SIGKILL) })

	if err := env.sess.Close(closeCtx(t)); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
	if err := syscall.Kill(pid, 0); !errors.Is(err, syscall.ESRCH) {
		t.Errorf("agent child %d after Close: kill(0) = %v, want ESRCH", pid, err)
	}
}

func childPID(t *testing.T, out string) int {
	t.Helper()
	_, rest, ok := strings.Cut(out, "child=")
	if !ok {
		t.Fatalf("no child PID in output %q", out)
	}
	var pid int
	if _, err := fmt.Sscanf(rest, "%d", &pid); err != nil {
		t.Fatalf("parse child PID from %q: %v", rest, err)
	}
	return pid
}

func TestSession_Exited_WhenAgentEndsOnItsOwn(t *testing.T) {
	env := startSession(t, "echo")
	env.output.waitFor(t, "agent ready")

	if err := env.sess.Write([]byte("exit\n")); err != nil {
		t.Fatal(err)
	}
	waitExited(t, env.sess)
	env.output.waitFor(t, "agent bye")
	if err := env.sess.ExitErr(); err != nil {
		t.Errorf("ExitErr() = %v, want nil for exit status 0", err)
	}
}

func TestStart_LaunchFailureCleansUp(t *testing.T) {
	launchErr := errors.New("launch broke")
	launcher := &fakeLauncher{err: launchErr}

	_, err := session.Start(session.Config{
		Launcher: launcher,
		Renderer: &signalRenderer{rendered: make(chan string, 1)},
		Inputs:   mcpserver.NewInputs(nil),
		Output:   newOutputSink(),
		Status:   newStatusSink(),
	})
	if !errors.Is(err, launchErr) {
		t.Fatalf("Start() error = %v, want it to wrap the launch error", err)
	}
	for name, path := range map[string]string{
		"MCP config":    launcher.launched().MCPConfigPath,
		"hook settings": launcher.launched().SettingsPath,
	} {
		if path == "" {
			t.Errorf("launcher got no %s path", name)
			continue
		}
		if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s after failed Start: stat error = %v, want not exist", name, err)
		}
	}
}

func TestStart_RejectsMissingDependencies(t *testing.T) {
	full := session.Config{
		Launcher: &fakeLauncher{mode: "echo"},
		Renderer: &signalRenderer{rendered: make(chan string, 1)},
		Inputs:   mcpserver.NewInputs(nil),
		Output:   newOutputSink(),
		Status:   newStatusSink(),
	}
	tests := []struct {
		name string
		edit func(*session.Config)
	}{
		{"launcher", func(c *session.Config) { c.Launcher = nil }},
		{"renderer", func(c *session.Config) { c.Renderer = nil }},
		{"inputs", func(c *session.Config) { c.Inputs = nil }},
		{"output", func(c *session.Config) { c.Output = nil }},
		{"status", func(c *session.Config) { c.Status = nil }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			cfg := full
			tt.edit(&cfg)
			if _, err := session.Start(cfg); !errors.Is(err, session.ErrInvalidConfig) {
				t.Errorf("Start() error = %v, want ErrInvalidConfig", err)
			}
		})
	}
}
