package desktop_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/doodlincorp/metamong/internal/canvas"
	"github.com/doodlincorp/metamong/internal/claudetrust"
	"github.com/doodlincorp/metamong/internal/desktop"
	"github.com/doodlincorp/metamong/internal/mcpapproval"
	"github.com/doodlincorp/metamong/internal/mcpserver"
	"github.com/doodlincorp/metamong/internal/session"
	"github.com/doodlincorp/metamong/internal/surface"
	"github.com/doodlincorp/metamong/internal/transcript"
	"github.com/doodlincorp/metamong/internal/uierr"
	"github.com/doodlincorp/metamong/internal/workdir"
)

// waitScript keeps the fake agent running until a line is written to it.
const waitScript = "echo ready; read _; echo bye"

type event struct {
	name string
	data any
}

// emitter records events like the Wails event manager would send them.
type emitter struct {
	mu   sync.Mutex
	seen []event
	more chan struct{}
	// onEmit, when set, sees each event before it is recorded.
	onEmit func(event)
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
	hook := e.onEmit
	e.mu.Unlock()
	if hook != nil {
		hook(event{name: name, data: d})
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

// output returns the decoded terminal output of one session.
func (e *emitter) output(t *testing.T, id string) string {
	t.Helper()
	var b strings.Builder
	for _, ev := range e.events() {
		if ev.name != desktop.EventTerminalOutput {
			continue
		}
		out, ok := ev.data.(desktop.TerminalOutput)
		if !ok {
			t.Fatalf("terminal:output data = %T, want desktop.TerminalOutput", ev.data)
		}
		if out.SessionID != id {
			continue
		}
		raw, err := base64.StdEncoding.DecodeString(out.Data)
		if err != nil {
			t.Fatalf("terminal:output data is not base64: %v", err)
		}
		b.Write(raw)
	}
	return b.String()
}

// terminalText waits until the terminal output of session id contains want.
func (e *emitter) terminalText(t *testing.T, id, want string) {
	t.Helper()
	e.waitFor(t, "terminal:output with "+want, func(event) bool {
		return strings.Contains(e.output(t, id), want)
	})
}

// sessionChanged waits for a session:changed event of id that satisfies match.
func (e *emitter) sessionChanged(t *testing.T, id, what string, match func(desktop.SessionInfo) bool) desktop.SessionInfo {
	t.Helper()
	return e.waitFor(t, "session:changed "+what, func(ev event) bool {
		info, ok := ev.data.(desktop.SessionInfo)
		return ev.name == desktop.EventSessionChanged && ok && info.SessionID == id && match(info)
	}).data.(desktop.SessionInfo)
}

func (e *emitter) waitStatus(t *testing.T, id string, want session.Status) {
	t.Helper()
	e.sessionChanged(t, id, string(want), func(i desktop.SessionInfo) bool { return i.Status == want })
}

// launcher runs a shell in place of the agent. Real claude is never started
// (spec D15).
type launcher struct {
	script string
	// err, when set, fails Command.
	err error
	// gate, when set, holds launch number gateAt (1-based) inside Command
	// until it is closed. entered is closed when that launch reaches Command.
	gate    chan struct{}
	gateAt  int
	entered chan struct{}

	mu   sync.Mutex
	runs []session.LaunchConfig
}

func (l *launcher) Command(c session.LaunchConfig) (*exec.Cmd, error) {
	l.mu.Lock()
	l.runs = append(l.runs, c)
	held := len(l.runs) == l.gateAt
	l.mu.Unlock()
	if l.gate != nil && held {
		close(l.entered)
		<-l.gate
	}
	if l.err != nil {
		return nil, l.err
	}
	cmd := exec.CommandContext(context.Background(), "/bin/sh", "-c", l.script)
	cmd.Dir = c.Dir
	return cmd, nil
}

// launched returns every launch so far, oldest first.
func (l *launcher) launched() []session.LaunchConfig {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Clone(l.runs)
}

func (l *launcher) last(t *testing.T) session.LaunchConfig {
	t.Helper()
	runs := l.launched()
	if len(runs) == 0 {
		t.Fatal("agent never launched")
	}
	return runs[len(runs)-1]
}

type env struct {
	dir      string
	attach   string
	emit     *emitter
	launcher *launcher
	ctrl     *desktop.Controller
}

func newEnv(t *testing.T, script string) *env {
	t.Helper()
	root := openRoot(t, t.TempDir())
	e := &env{dir: t.TempDir(), attach: root.Dir(), emit: newEmitter(), launcher: &launcher{script: script}}
	e.ctrl = desktop.NewController(desktop.Config{
		Launcher: e.launcher, Emitter: e.emit, Dir: e.dir, Attachments: root,
	})
	t.Cleanup(func() {
		if err := e.ctrl.Close(closeCtx(t)); err != nil {
			t.Errorf("Close() error = %v", err)
		}
	})
	return e
}

func (e *env) newSession(t *testing.T) string {
	t.Helper()
	id, err := e.ctrl.Sessions().New()
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	if id == "" {
		t.Fatal("New() returned an empty session_id")
	}
	return id
}

// exit makes the waitScript agent of id end and waits for exited.
func (e *env) exit(t *testing.T, id string) {
	t.Helper()
	e.emit.terminalText(t, id, "ready")
	if err := e.ctrl.Terminal().Write(id, "\n"); err != nil {
		t.Fatalf("Write() error = %v", err)
	}
	e.emit.waitStatus(t, id, session.StatusExited)
}

// gated makes the launcher hold the first launch inside Command until
// release is called.
func (e *env) gated() (entered <-chan struct{}, release func()) { return e.gatedAt(1) }

// gatedAt makes the launcher hold launch number n inside Command until
// release is called.
func (e *env) gatedAt(n int) (entered <-chan struct{}, release func()) {
	e.launcher.gateAt = n
	e.launcher.gate = make(chan struct{})
	e.launcher.entered = make(chan struct{})
	return e.launcher.entered, sync.OnceFunc(func() { close(e.launcher.gate) })
}

type newResult struct {
	id  string
	err error
}

// newAsync runs New in a goroutine and returns its result channel.
func (e *env) newAsync() <-chan newResult {
	done := make(chan newResult, 1)
	go func() {
		id, err := e.ctrl.Sessions().New()
		done <- newResult{id, err}
	}()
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

func closeCtx(t *testing.T) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	return ctx
}

// assertRemoved fails t if path still exists.
func assertRemoved(t *testing.T, path string) {
	t.Helper()
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("%s: stat error = %v, want not exist", filepath.Base(path), err)
	}
}

// waitRemoved polls until path is gone. Use it only where no event marks the
// end of the cleanup: the cleanup after an agent exits by itself runs in the
// background and sends nothing when it ends (spec §4.3).
func waitRemoved(t *testing.T, path string) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		_, err := os.Stat(path)
		if errors.Is(err, os.ErrNotExist) {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("%s still exists: stat error = %v", filepath.Base(path), err)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestSessions_New_RunsAgentInWorkdirAndStreamsOutput(t *testing.T) {
	e := newEnv(t, "echo ready; exec cat")

	id := e.newSession(t)

	if got := e.launcher.last(t); got.Dir != e.dir || got.Resume != "" {
		t.Errorf("launch = {Dir:%q Resume:%q}, want {Dir:%q Resume:\"\"}", got.Dir, got.Resume, e.dir)
	}
	e.emit.terminalText(t, id, "ready")
	if err := e.ctrl.Terminal().Write(id, "hello\n"); err != nil {
		t.Fatalf("Write() error = %v", err)
	}
	e.emit.terminalText(t, id, "hello")
}

func TestSessions_New_KeepsSessionsApart(t *testing.T) {
	e := newEnv(t, "exec cat")
	a, b := e.newSession(t), e.newSession(t)
	if a == b {
		t.Fatalf("New() returned %q twice", a)
	}

	if err := e.ctrl.Terminal().Write(b, "only-b\n"); err != nil {
		t.Fatalf("Write(b) error = %v", err)
	}
	e.emit.terminalText(t, b, "only-b")
	if strings.Contains(e.emit.output(t, a), "only-b") {
		t.Error("input to session b reached session a")
	}
	if runs := e.launcher.launched(); len(runs) != 2 || runs[0].Token == runs[1].Token {
		t.Errorf("launches = %d, want 2 with different tokens", len(runs))
	}
}

func TestSessions_New_ReportsSessionWithWarnings(t *testing.T) {
	e := newEnv(t, "exec cat")
	if err := os.WriteFile(filepath.Join(e.dir, ".mcp.json"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}

	id := e.newSession(t)

	want := desktop.SessionInfo{SessionID: id, Title: "", Status: desktop.StatusIdle, Warnings: []string{".mcp.json"}}
	got := e.emit.sessionChanged(t, id, "after New", func(desktop.SessionInfo) bool { return true })
	if !sameInfo(got, want) {
		t.Errorf("session:changed = %+v, want %+v", got, want)
	}
	if list := e.ctrl.Sessions().List(); len(list) != 1 || !sameInfo(list[0], want) {
		t.Errorf("List() = %+v, want [%+v]", list, want)
	}
	if err := os.WriteFile(filepath.Join(e.dir, ".mcp.json"), nil, 0o600); err != nil {
		t.Errorf(".mcp.json was removed: %v", err)
	}
}

func TestSessions_List_WarningsAreNeverNil(t *testing.T) {
	e := newEnv(t, "exec cat")
	e.newSession(t)

	raw, err := json.Marshal(e.ctrl.Sessions().List())
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"warnings":[]`) {
		t.Errorf("List() JSON = %s, want an empty warnings array", raw)
	}
}

func sameInfo(a, b desktop.SessionInfo) bool {
	return a.SessionID == b.SessionID && a.Title == b.Title && a.Status == b.Status && slices.Equal(a.Warnings, b.Warnings)
}

func TestSessions_New_RefusesUnsafeWorkdir(t *testing.T) {
	e := newEnv(t, "exec cat")
	if err := os.Chmod(e.dir, 0o777); err != nil {
		t.Fatal(err)
	}

	if _, err := e.ctrl.Sessions().New(); !errors.Is(err, workdir.ErrUnsafe) {
		t.Errorf("New() error = %v, want workdir.ErrUnsafe", err)
	}
	if n := len(e.launcher.launched()); n != 0 {
		t.Errorf("agent launched %d times, want 0", n)
	}
	if list := e.ctrl.Sessions().List(); len(list) != 0 {
		t.Errorf("List() = %+v, want none", list)
	}
}

func TestSessions_New_StartFailureLeavesNoTab(t *testing.T) {
	e := newEnv(t, "exec cat")
	e.launcher.err = errors.New("no agent")

	if _, err := e.ctrl.Sessions().New(); err == nil {
		t.Fatal("New() error = nil, want the start error")
	}
	if list := e.ctrl.Sessions().List(); len(list) != 0 {
		t.Errorf("List() = %+v, want none", list)
	}
	var last desktop.SessionInfo
	for _, ev := range e.emit.events() {
		if info, ok := ev.data.(desktop.SessionInfo); ok {
			last = info
		}
	}
	if last.SessionID == "" || last.Status != desktop.StatusClosed {
		t.Errorf("last session:changed = %+v, want closed", last)
	}
}

func TestSessions_New_AtMostEightRunning(t *testing.T) {
	e := newEnv(t, waitScript)
	ids := make([]string, desktop.MaxSessions)
	for i := range ids {
		ids[i] = e.newSession(t)
	}

	if _, err := e.ctrl.Sessions().New(); !errors.Is(err, desktop.ErrTooManySessions) {
		t.Errorf("New() with %d running error = %v, want ErrTooManySessions", desktop.MaxSessions, err)
	}
	if n := len(e.launcher.launched()); n != desktop.MaxSessions {
		t.Errorf("agent launched %d times, want %d", n, desktop.MaxSessions)
	}

	// An exited session no longer counts, but it cannot be reopened while
	// eight others run.
	e.exit(t, ids[0])
	ninth := e.newSession(t)
	if err := e.ctrl.Sessions().Reopen(ids[0]); !errors.Is(err, desktop.ErrTooManySessions) {
		t.Errorf("Reopen() with %d running error = %v, want ErrTooManySessions", desktop.MaxSessions, err)
	}
	if err := e.ctrl.Sessions().Close(ninth); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
	if err := e.ctrl.Sessions().Reopen(ids[0]); err != nil {
		t.Errorf("Reopen() with %d running error = %v", desktop.MaxSessions-1, err)
	}
}

func TestSessions_New_ClosedStartCountsUntilItEnds(t *testing.T) {
	e := newEnv(t, waitScript)
	entered, release := e.gated()
	defer release()
	started := e.newAsync()
	wait(t, "agent launch", entered)
	if err := e.ctrl.Sessions().Close(startingID(t, e)); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
	for range desktop.MaxSessions - 1 {
		e.newSession(t)
	}

	if _, err := e.ctrl.Sessions().New(); !errors.Is(err, desktop.ErrTooManySessions) {
		t.Errorf("New() with a closed start still running error = %v, want ErrTooManySessions", err)
	}
	release()
	wait(t, "abandoned New", started)
	e.newSession(t)
}

func TestSessions_UnknownSession(t *testing.T) {
	e := newEnv(t, "exec cat")
	e.newSession(t)
	s, term := e.ctrl.Sessions(), e.ctrl.Terminal()

	for name, err := range map[string]error{
		"Write":  term.Write("nope", "x"),
		"Resize": term.Resize("nope", 80, 24),
		"Send":   s.Send("nope", "hi"),
		"Reopen": s.Reopen("nope"),
		"Close":  s.Close("nope"),
		"Submit": e.ctrl.Submit(desktop.FormSubmit{SessionID: "nope", SurfaceID: "f", Revision: 1}),
		"Cancel": e.ctrl.Cancel(desktop.FormCancel{SessionID: "nope", SurfaceID: "f", Revision: 1}),
	} {
		if !errors.Is(err, desktop.ErrUnknownSession) {
			t.Errorf("%s(unknown) error = %v, want ErrUnknownSession", name, err)
		}
	}
	if _, err := e.ctrl.Store("nope"); !errors.Is(err, desktop.ErrUnknownSession) {
		t.Errorf("Store(unknown) error = %v, want ErrUnknownSession", err)
	}
	if _, err := s.Messages("nope"); !errors.Is(err, desktop.ErrUnknownSession) {
		t.Errorf("Messages(unknown) error = %v, want ErrUnknownSession", err)
	}
}

func TestSessions_WriteAndSend_FailAfterExit(t *testing.T) {
	e := newEnv(t, waitScript)
	id := e.newSession(t)
	e.exit(t, id)

	if err := e.ctrl.Terminal().Write(id, "x"); !errors.Is(err, desktop.ErrNotRunning) {
		t.Errorf("Write() after exit error = %v, want ErrNotRunning", err)
	}
	if err := e.ctrl.Sessions().Send(id, "hi"); !errors.Is(err, desktop.ErrNotRunning) {
		t.Errorf("Send() after exit error = %v, want ErrNotRunning", err)
	}
}

func TestTerminal_Resize_ChangesSessionSize(t *testing.T) {
	e := newEnv(t, "echo ready; read _; stty size; exec cat")
	id := e.newSession(t)
	e.emit.terminalText(t, id, "ready")

	if err := e.ctrl.Terminal().Resize(id, 120, 40); err != nil {
		t.Fatalf("Resize() error = %v", err)
	}
	if err := e.ctrl.Terminal().Write(id, "\n"); err != nil {
		t.Fatal(err)
	}
	e.emit.terminalText(t, id, "40 120")
}

func TestTerminal_Resize_DuringStartAppliesAfterStart(t *testing.T) {
	e := newEnv(t, "echo ready; read _; stty size; exec cat")
	entered, release := e.gated()
	defer release()
	started := e.newAsync()
	wait(t, "agent launch", entered)
	id := e.emit.waitFor(t, "session:changed of the starting session", func(ev event) bool {
		return ev.name == desktop.EventSessionChanged
	}).data.(desktop.SessionInfo).SessionID

	if err := e.ctrl.Terminal().Resize(id, 120, 40); err != nil {
		t.Fatalf("Resize() during start error = %v", err)
	}
	release()
	if r := wait(t, "New", started); r.err != nil || r.id != id {
		t.Fatalf("New() = %q, %v; want %q, nil", r.id, r.err, id)
	}
	e.emit.terminalText(t, id, "ready")
	if err := e.ctrl.Terminal().Write(id, "\n"); err != nil {
		t.Fatal(err)
	}
	e.emit.terminalText(t, id, "40 120")
}

func TestTerminal_Resize_RejectsOutOfRange(t *testing.T) {
	e := newEnv(t, "exec cat")
	id := e.newSession(t)

	for _, size := range [][2]int{{0, 24}, {80, 0}, {-1, 24}, {65536, 24}, {80, 65536}} {
		if err := e.ctrl.Terminal().Resize(id, size[0], size[1]); !errors.Is(err, desktop.ErrInvalidSize) {
			t.Errorf("Resize(%d, %d) error = %v, want ErrInvalidSize", size[0], size[1], err)
		}
	}
}

func TestSessions_SendDoesNotWriteDuringConfirmation(t *testing.T) {
	e := newEnv(t, "stty raw -echo; echo ready; head -c 20 | od -An -tx1 -v; exec cat")
	id := e.newSession(t)
	e.emit.terminalText(t, id, "ready")
	e.postStatusPayload(t, "PermissionRequest", map[string]string{})
	if err := e.ctrl.Sessions().SendTracked(id, "blocked", "blocked-receipt"); err == nil {
		t.Fatal("submitted text during a Claude confirmation")
	}
	e.postStatusPayload(t, "Stop", map[string]string{})
	if err := e.ctrl.Sessions().Send(id, "allowed"); err != nil {
		t.Fatal(err)
	}
	want := hexOf("\x1b[200~allowed\x1b[201~\r")
	e.emit.waitFor(t, "only allowed input reaches the PTY", func(event) bool {
		return strings.Join(strings.Fields(e.emit.output(t, id)), "") == "ready"+want
	})
}

func TestSessions_Send_PastesTextAndSubmits(t *testing.T) {
	// The agent prints the first 21 bytes it reads as hex.
	e := newEnv(t, "stty raw -echo; echo ready; head -c 21 | od -An -tx1 -v")
	id := e.newSession(t)
	e.emit.terminalText(t, id, "ready")

	if err := e.ctrl.Sessions().Send(id, "a\x1b[31m\x03b\n\u009bc"); err != nil {
		t.Fatalf("Send() error = %v", err)
	}

	want := hexOf("\x1b[200~a[31mb\rc\x1b[201~\r")
	e.emit.waitFor(t, "pasted bytes", func(event) bool {
		return strings.Contains(strings.Join(strings.Fields(e.emit.output(t, id)), ""), want)
	})
}

func TestSessions_ConcurrentSendsKeepPasteAndSubmitTogether(t *testing.T) {
	e := newEnv(t, "stty raw -echo; echo ready; head -c 28 | od -An -tx1 -v")
	id := e.newSession(t)
	e.emit.terminalText(t, id, "ready")
	start := make(chan struct{})
	results := make(chan error, 2)
	for _, message := range []string{"a", "b"} {
		go func() {
			<-start
			results <- e.ctrl.Sessions().Send(id, message)
		}()
	}
	close(start)
	for range 2 {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
	a, b := "\x1b[200~a\x1b[201~\r", "\x1b[200~b\x1b[201~\r"
	e.emit.waitFor(t, "two complete submissions", func(event) bool {
		output := strings.Join(strings.Fields(e.emit.output(t, id)), "")
		return strings.Contains(output, hexOf(a+b)) || strings.Contains(output, hexOf(b+a))
	})
}

func TestSessions_InterruptWritesEscapeToClaude(t *testing.T) {
	e := newEnv(t, "stty raw -echo; echo ready; head -c 1 | od -An -tx1")
	id := e.newSession(t)
	e.emit.terminalText(t, id, "ready")

	if err := e.ctrl.Sessions().Interrupt(id); err != nil {
		t.Fatalf("Interrupt() error = %v", err)
	}
	e.emit.terminalText(t, id, "1b")
}

func hexOf(s string) string {
	return fmt.Sprintf("%x", s)
}

func TestSessions_Send_RejectsEmptyOrTooLongText(t *testing.T) {
	e := newEnv(t, "exec cat")
	id := e.newSession(t)

	for name, text := range map[string]string{
		"empty":      "",
		"whitespace": " \n\t\r",
		"only ESC":   "\x1b \x1b",
		"too long":   strings.Repeat("a", desktop.MaxSendBytes+1),
		"not UTF-8":  "\xff",
	} {
		if err := e.ctrl.Sessions().Send(id, text); !errors.Is(err, desktop.ErrInvalidText) {
			t.Errorf("Send(%s) error = %v, want ErrInvalidText", name, err)
		}
	}
	if err := e.ctrl.Sessions().Send(id, strings.Repeat("a", desktop.MaxSendBytes)); err != nil {
		t.Errorf("Send(64 KiB) error = %v", err)
	}
}

func TestSessions_Close_EndsSessionAndRemovesTab(t *testing.T) {
	e := newEnv(t, "echo ready; exec cat")
	id := e.newSession(t)
	other := e.newSession(t)
	e.emit.terminalText(t, id, "ready")
	cfg := e.launcher.launched()[0]

	if err := e.ctrl.Sessions().Close(id); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	e.emit.waitStatus(t, id, desktop.StatusClosed)
	if _, err := os.Stat(cfg.MCPConfigPath); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("MCP config after Close: stat error = %v, want not exist", err)
	}
	if list := e.ctrl.Sessions().List(); len(list) != 1 || list[0].SessionID != other {
		t.Errorf("List() = %+v, want only %s", list, other)
	}
	if err := e.ctrl.Terminal().Write(id, "x"); !errors.Is(err, desktop.ErrUnknownSession) {
		t.Errorf("Write() after Close error = %v, want ErrUnknownSession", err)
	}
	if err := e.ctrl.Terminal().Write(other, "still\n"); err != nil {
		t.Errorf("Write(other) error = %v", err)
	}
}

func TestSessions_New_LaunchesWithoutAttachmentFolder(t *testing.T) {
	e := newEnv(t, "echo ready; exec cat")
	id := e.newSession(t)
	e.emit.terminalText(t, id, "ready")

	if dir := e.launcher.last(t).AddDir; dir != "" {
		t.Errorf("AddDir = %q, want none", dir)
	}
	if n := sessionFolderCount(t, e.attach); n != 0 {
		t.Errorf("run folder holds %d session folders before any save, want 0", n)
	}
}

func TestSessions_SaveAttachment_StoresFileInSessionFolder(t *testing.T) {
	e := newEnv(t, "echo ready; exec cat")
	id := e.newSession(t)
	e.emit.terminalText(t, id, "ready")
	dir := filepath.Join(e.attach, id)

	first, err := e.ctrl.Sessions().SaveAttachment(id, "../../shot.png", []byte("png"))
	if err != nil {
		t.Fatalf("SaveAttachment() error = %v", err)
	}
	second, err := e.ctrl.Sessions().SaveAttachment(id, "../../shot.png", []byte("other"))
	if err != nil {
		t.Fatalf("SaveAttachment() second error = %v", err)
	}

	if first == second {
		t.Errorf("two saves share path %q", first)
	}
	for path, want := range map[string]string{first: "png", second: "other"} {
		if filepath.Dir(path) != dir || !strings.HasSuffix(path, "shot.png") {
			t.Errorf("path = %q, want a shot.png in %q", path, dir)
		}
		if got, err := os.ReadFile(path); err != nil || string(got) != want {
			t.Errorf("file %q = %q, %v; want %q", path, got, err, want)
		}
	}
}

// assertCode fails t unless err carries the user-facing error code want.
func assertCode(t *testing.T, err error, want string) {
	t.Helper()
	var ue *uierr.Error
	if !errors.As(err, &ue) || ue.Code() != want {
		t.Errorf("error = %v, want code %q", err, want)
	}
}

// sessionFolderCount returns the number of folders in the run folder dir.
func sessionFolderCount(t *testing.T, dir string) int {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("ReadDir(%s) error = %v", dir, err)
	}
	n := 0
	for _, e := range entries {
		if e.IsDir() {
			n++
		}
	}
	return n
}

// attachmentCount returns the number of files in dir.
func attachmentCount(t *testing.T, dir string) int {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("ReadDir(%s) error = %v", dir, err)
	}
	return len(entries)
}

func TestSessions_SaveAttachment_SizeLimitIsInclusive(t *testing.T) {
	e := newEnv(t, "echo ready; exec cat")
	id := e.newSession(t)
	e.emit.terminalText(t, id, "ready")

	if _, err := e.ctrl.Sessions().SaveAttachment(id, "max.bin", make([]byte, desktop.MaxAttachmentBytes)); err != nil {
		t.Fatalf("SaveAttachment() at the limit error = %v", err)
	}
	_, err := e.ctrl.Sessions().SaveAttachment(id, "big.bin", make([]byte, desktop.MaxAttachmentBytes+1))

	assertCode(t, err, "attachment_too_large")
	if n := attachmentCount(t, filepath.Join(e.attach, id)); n != 1 {
		t.Errorf("attachment dir holds %d files, want 1", n)
	}
}

func TestSessions_SaveAttachment_RefusesPastSessionCount(t *testing.T) {
	e := newEnv(t, "echo ready; exec cat")
	id := e.newSession(t)
	e.emit.terminalText(t, id, "ready")
	for i := range desktop.MaxSessionAttachments {
		if _, err := e.ctrl.Sessions().SaveAttachment(id, "a.txt", []byte("x")); err != nil {
			t.Fatalf("SaveAttachment() #%d error = %v", i+1, err)
		}
	}

	_, err := e.ctrl.Sessions().SaveAttachment(id, "a.txt", []byte("x"))

	assertCode(t, err, "attachment_limit")
	if n := attachmentCount(t, filepath.Join(e.attach, id)); n != desktop.MaxSessionAttachments {
		t.Errorf("attachment dir holds %d files, want %d", n, desktop.MaxSessionAttachments)
	}
}

func TestSessions_SaveAttachment_RefusesPastSessionTotal(t *testing.T) {
	e := newEnv(t, "echo ready; exec cat")
	id := e.newSession(t)
	e.emit.terminalText(t, id, "ready")
	full := make([]byte, desktop.MaxAttachmentBytes)
	for i := range desktop.MaxSessionAttachmentBytes / desktop.MaxAttachmentBytes {
		if _, err := e.ctrl.Sessions().SaveAttachment(id, "a.bin", full); err != nil {
			t.Fatalf("SaveAttachment() #%d error = %v", i+1, err)
		}
	}

	_, err := e.ctrl.Sessions().SaveAttachment(id, "b.bin", []byte("x"))

	assertCode(t, err, "attachment_limit")
}

func TestSessions_SaveAttachment_UnavailableWhenFolderCannotBeOpened(t *testing.T) {
	e := newEnv(t, "echo ready; exec cat")
	id := e.newSession(t)
	e.emit.terminalText(t, id, "ready")
	if err := os.WriteFile(filepath.Join(e.attach, id), nil, 0o600); err != nil {
		t.Fatal(err)
	}

	_, err := e.ctrl.Sessions().SaveAttachment(id, "a.txt", []byte("x"))

	assertCode(t, err, "attachments_unavailable")
}

// Paths under the agent's working directory can be swapped for links, so a
// save stays in the folder the app opened even after its path changes.
func TestSessions_SaveAttachment_StaysInOpenedFolderAfterLinkSwap(t *testing.T) {
	e := newEnv(t, "echo ready; exec cat")
	id := e.newSession(t)
	e.emit.terminalText(t, id, "ready")
	parent, outside := filepath.Dir(e.attach), t.TempDir()
	if err := os.Rename(parent, parent+".moved"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, parent); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(outside, filepath.Base(e.attach)), 0o700); err != nil {
		t.Fatal(err)
	}

	if _, err := e.ctrl.Sessions().SaveAttachment(id, "a.txt", []byte("x")); err != nil {
		t.Fatalf("SaveAttachment() error = %v", err)
	}

	if n := attachmentCount(t, filepath.Join(outside, filepath.Base(e.attach))); n != 0 {
		t.Errorf("folder outside holds %d entries, want 0", n)
	}
}

func TestSessions_SaveAttachment_RefusesSessionFolderLinkedOutside(t *testing.T) {
	e := newEnv(t, "echo ready; exec cat")
	id := e.newSession(t)
	e.emit.terminalText(t, id, "ready")
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(e.attach, id)); err != nil {
		t.Fatal(err)
	}

	_, err := e.ctrl.Sessions().SaveAttachment(id, "a.txt", []byte("x"))

	assertCode(t, err, "attachments_unavailable")
	if n := attachmentCount(t, outside); n != 0 {
		t.Errorf("folder outside holds %d entries, want 0", n)
	}
}

func TestSessions_SaveAttachment_UnknownSession(t *testing.T) {
	e := newEnv(t, "echo ready; exec cat")

	_, err := e.ctrl.Sessions().SaveAttachment("s_unknown", "a.txt", []byte("x"))

	if !errors.Is(err, desktop.ErrUnknownSession) {
		t.Errorf("error = %v, want ErrUnknownSession", err)
	}
}

func TestSessions_SaveAttachment_OffWithoutFolder(t *testing.T) {
	l := &launcher{script: "echo ready; exec cat"}
	emit := newEmitter()
	ctrl := desktop.NewController(desktop.Config{Launcher: l, Emitter: emit, Dir: t.TempDir()})
	t.Cleanup(func() {
		if err := ctrl.Close(closeCtx(t)); err != nil {
			t.Errorf("Close() error = %v", err)
		}
	})
	id, err := ctrl.Sessions().New()
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}

	_, err = ctrl.Sessions().SaveAttachment(id, "a.txt", []byte("x"))

	assertCode(t, err, "attachments_unavailable")
}

func TestController_Close_RemovesAttachments(t *testing.T) {
	e := newEnv(t, "echo ready; exec cat")
	id := e.newSession(t)
	e.emit.terminalText(t, id, "ready")
	path, err := e.ctrl.Sessions().SaveAttachment(id, "note.txt", []byte("hi"))
	if err != nil {
		t.Fatalf("SaveAttachment() error = %v", err)
	}

	if err := e.ctrl.Close(closeCtx(t)); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	assertRemoved(t, filepath.Dir(path))
}

func TestSessions_FailedNew_LeavesNoAttachmentFolder(t *testing.T) {
	e := newEnv(t, "echo ready; exec cat")
	e.launcher.err = errors.New("no agent")

	if _, err := e.ctrl.Sessions().New(); err == nil {
		t.Fatal("New() succeeded with a failing launcher")
	}

	if n := sessionFolderCount(t, e.attach); n != 0 {
		t.Errorf("run folder holds %d session folders, want 0", n)
	}
}

func TestSessions_Close_RemovesAttachments(t *testing.T) {
	e := newEnv(t, "echo ready; exec cat")
	id := e.newSession(t)
	e.emit.terminalText(t, id, "ready")
	path, err := e.ctrl.Sessions().SaveAttachment(id, "note.txt", []byte("hi"))
	if err != nil {
		t.Fatalf("SaveAttachment() error = %v", err)
	}

	if err := e.ctrl.Sessions().Close(id); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	assertRemoved(t, filepath.Dir(path))
}

func TestSessions_AgentExit_CleansUpAndKeepsTab(t *testing.T) {
	e := newEnv(t, waitScript)
	id := e.newSession(t)

	e.exit(t, id)

	waitRemoved(t, e.launcher.last(t).MCPConfigPath)
	list := e.ctrl.Sessions().List()
	if len(list) != 1 || list[0].SessionID != id || list[0].Status != session.StatusExited {
		t.Errorf("List() = %+v, want %s exited", list, id)
	}
	if _, err := e.ctrl.Store(id); err != nil {
		t.Errorf("Store() after exit error = %v, want the kept canvas", err)
	}
}

// claudeConfigDir points CLAUDE_CONFIG_DIR at a temp dir and returns the
// real path of a projects folder inside it.
func claudeConfigDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("CLAUDE_CONFIG_DIR", dir)
	projects := filepath.Join(dir, "projects", "-Users-me--metamong")
	if err := os.MkdirAll(projects, 0o700); err != nil {
		t.Fatal(err)
	}
	resolved, err := filepath.EvalSymlinks(projects)
	if err != nil {
		t.Fatal(err)
	}
	return resolved
}

// postPromptHook sends a UserPromptSubmit hook request for the latest launch
// like Claude Code does.
func (e *env) postPromptHook(t *testing.T, transcriptPath string) {
	t.Helper()
	e.postStatusHook(t, "UserPromptSubmit", transcriptPath)
}

func (e *env) postStatusHook(t *testing.T, hookEvent, transcriptPath string) {
	t.Helper()
	e.postStatusPayload(t, hookEvent, map[string]string{"transcript_path": transcriptPath})
}

func (e *env) postStatusPayload(t *testing.T, hookEvent string, payload map[string]string) {
	t.Helper()
	cfg := e.launcher.last(t)
	raw, err := os.ReadFile(cfg.SettingsPath)
	if err != nil {
		t.Fatalf("read hook settings: %v", err)
	}
	var settings struct {
		Hooks map[string][]struct {
			Hooks []struct {
				URL string `json:"url"`
			} `json:"hooks"`
		} `json:"hooks"`
	}
	if err := json.Unmarshal(raw, &settings); err != nil {
		t.Fatalf("hook settings %s: %v", raw, err)
	}
	groups := settings.Hooks[hookEvent]
	if hookEvent == "PreBash" {
		groups = slices.DeleteFunc(settings.Hooks["PreToolUse"], func(group struct {
			Hooks []struct {
				URL string `json:"url"`
			} `json:"hooks"`
		},
		) bool {
			return len(group.Hooks) != 1 || !strings.HasSuffix(group.Hooks[0].URL, "/PreBash")
		})
	}
	if len(groups) != 1 || len(groups[0].Hooks) != 1 {
		t.Fatalf("hook settings for %s = %+v, want one hook", hookEvent, groups)
	}
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, groups[0].Hooks[0].URL, strings.NewReader(string(body)))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+cfg.Token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("hook %s: %v", hookEvent, err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("hook %s status = %d, want 204", hookEvent, resp.StatusCode)
	}
}

func TestSessions_SubagentRecordsAreScopedToTheParent(t *testing.T) {
	projects := claudeConfigDir(t)
	e := newEnv(t, waitScript)
	id := e.newSession(t)
	const parentID = "c0ffee00-0000-4000-8000-000000000012"
	parent := filepath.Join(projects, parentID+".jsonl")
	writeTranscript(t, parent, userLine("u1", "parent"))
	dir := filepath.Join(projects, parentID, "subagents")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	writeTranscript(t, filepath.Join(dir, "agent-a1.jsonl"), userLine("u2", "child"))
	if err := os.Symlink(parent, filepath.Join(dir, "agent-link.jsonl")); err != nil {
		t.Fatal(err)
	}
	e.postPromptHook(t, parent)
	ids, err := e.ctrl.Sessions().Subagents(id)
	if err != nil || !slices.Equal(ids, []string{"a1"}) {
		t.Fatalf("subagents = %v, err = %v", ids, err)
	}
	messages, err := e.ctrl.Sessions().SubagentMessages(id, "a1")
	if err != nil || len(messages) != 1 || messages[0].Text != "child" {
		t.Fatalf("messages = %v, err = %v", messages, err)
	}
	if _, err := e.ctrl.Sessions().SubagentMessages(id, "link"); err == nil {
		t.Fatal("opened a symlink instead of a subagent record")
	}
}

func TestSessions_SubagentsListsTheMostRecentRecordsFirst(t *testing.T) {
	projects := claudeConfigDir(t)
	e := newEnv(t, waitScript)
	id := e.newSession(t)
	const parentID = "c0ffee00-0000-4000-8000-000000000013"
	parent := filepath.Join(projects, parentID+".jsonl")
	writeTranscript(t, parent, userLine("u1", "parent"))
	dir := filepath.Join(projects, parentID, "subagents")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	base := time.Now().Add(-time.Hour)
	for i := range 257 {
		name := filepath.Join(dir, fmt.Sprintf("agent-a%03d.jsonl", i))
		writeTranscript(t, name, userLine("u", "child"))
		modified := base.Add(time.Duration(i) * time.Second)
		if err := os.Chtimes(name, modified, modified); err != nil {
			t.Fatal(err)
		}
	}
	e.postPromptHook(t, parent)
	ids, err := e.ctrl.Sessions().Subagents(id)
	if err != nil {
		t.Fatalf("Subagents() error = %v", err)
	}
	if len(ids) != 256 || ids[0] != "a256" || ids[255] != "a001" {
		t.Fatalf("Subagents() got %d ids from %v to %v, want 256 from a256 to a001", len(ids), ids[0], ids[len(ids)-1])
	}
}

func TestSessions_UsageIsAuthenticatedAndPublishedOnlyToItsSession(t *testing.T) {
	e := newEnv(t, waitScript)
	other := e.newSession(t)
	id := e.newSession(t)
	cfg := e.launcher.last(t)
	raw, err := os.ReadFile(cfg.SettingsPath)
	if err != nil {
		t.Fatal(err)
	}
	var settings struct {
		Hooks map[string][]struct {
			Hooks []struct{ URL string } `json:"hooks"`
		} `json:"hooks"`
	}
	if err := json.Unmarshal(raw, &settings); err != nil {
		t.Fatal(err)
	}
	endpoint := strings.TrimSuffix(settings.Hooks["UserPromptSubmit"][0].Hooks[0].URL, "UserPromptSubmit") + "metamongUsage"
	post := func(authorize bool, payload string) int {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, endpoint, strings.NewReader(payload))
		if err != nil {
			t.Fatal(err)
		}
		if authorize {
			req.Header.Set("Authorization", "Bearer "+cfg.Token)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		return resp.StatusCode
	}
	const contextOnly = `{"context_window":{"context_window_size":200000,"used_percentage":12}}`
	const ratesOnly = `{"rate_limits":{"five_hour":{"used_percentage":14},"seven_day":{"used_percentage":27,"resets_at":1}}}`
	if got := post(false, contextOnly); got != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status = %d", got)
	}
	if got := post(true, ratesOnly); got != http.StatusNoContent {
		t.Fatalf("authenticated rate status = %d", got)
	}
	if got := post(true, contextOnly); got != http.StatusNoContent {
		t.Fatalf("authenticated status = %d", got)
	}
	confirmed := e.emit.sessionChanged(t, id, "with usage", func(info desktop.SessionInfo) bool {
		return info.Usage != nil && info.Usage.Context != nil && info.Usage.Context.Size == 200000
	})
	assertUsageWindows(t, confirmed.Usage.Rates)
	for _, info := range e.ctrl.Sessions().List() {
		if info.SessionID == other && info.Usage != nil {
			t.Fatal("usage leaked to a different session")
		}
	}
}

func assertUsageWindows(t *testing.T, rates *session.RateUsage) {
	t.Helper()
	if rates == nil || rates.FiveHour == nil || rates.FiveHour.Used != 14 || rates.SevenDay != nil {
		t.Fatal("context update did not preserve just the unexpired account usage")
	}
}

func TestSessions_TrackedSendRequiresMatchingClaudePrompt(t *testing.T) {
	e := newEnv(t, "exec cat")
	id := e.newSession(t)
	if err := e.ctrl.Sessions().SendTracked(id, "next order", "receipt-1"); err != nil {
		t.Fatal(err)
	}
	if err := e.ctrl.Sessions().SendTracked(id, "another message", "receipt-2"); err == nil {
		t.Fatal("a second send replaced a request still waiting for Claude's receipt")
	}
	e.postStatusPayload(t, "UserPromptSubmit", map[string]string{"prompt": "different prompt"})
	if got := e.ctrl.Sessions().List()[0].ReceivedPromptID; got != "" {
		t.Fatalf("unrelated prompt confirmed receipt %q", got)
	}
	e.postStatusPayload(t, "UserPromptSubmit", map[string]string{"prompt": "next order", "prompt_id": "claude-prompt"})
	e.emit.sessionChanged(t, id, "with matching prompt receipt", func(info desktop.SessionInfo) bool {
		return info.ReceivedPromptID == "receipt-1"
	})
	e.postStatusPayload(t, "Stop", map[string]string{"prompt_id": "unrelated"})
	if info := e.ctrl.Sessions().List()[0]; info.CompletedPromptID != "" || info.Status != session.StatusWorking {
		t.Fatalf("unrelated stop changed status to %q and completed %q", info.Status, info.CompletedPromptID)
	}
	e.postStatusPayload(t, "Stop", map[string]string{"prompt_id": "claude-prompt"})
	e.emit.sessionChanged(t, id, "with matching completed prompt", func(info desktop.SessionInfo) bool {
		return info.CompletedPromptID == "receipt-1" && info.Status == session.StatusDone
	})
	e.postStatusPayload(t, "UserPromptSubmit", map[string]string{"prompt": "new request", "prompt_id": "next-prompt"})
	e.postStatusPayload(t, "StopFailure", map[string]string{"prompt_id": "claude-prompt"})
	if info := e.ctrl.Sessions().List()[0]; info.Status != session.StatusWorking || info.CompletedPromptFailed {
		t.Fatalf("late failure changed status to %q, failed=%v", info.Status, info.CompletedPromptFailed)
	}
}

func TestSessions_TrackedSendReportsResponseFailure(t *testing.T) {
	e := newEnv(t, "exec cat")
	id := e.newSession(t)
	if err := e.ctrl.Sessions().SendTracked(id, "next order", "receipt-1"); err != nil {
		t.Fatal(err)
	}
	e.postStatusPayload(t, "UserPromptSubmit", map[string]string{"prompt": "next order", "prompt_id": "claude-prompt"})
	e.postStatusPayload(t, "StopFailure", map[string]string{"prompt_id": "claude-prompt"})
	info := e.ctrl.Sessions().List()[0]
	if info.CompletedPromptID != "receipt-1" || !info.CompletedPromptFailed {
		t.Fatal("failed response did not report a matching terminal outcome")
	}
}

func TestSessions_TrackedSendRecognizesClaudePasteWrapper(t *testing.T) {
	e := newEnv(t, "exec cat")
	id := e.newSession(t)
	if err := e.ctrl.Sessions().SendTracked(id, "line one\nline two", "paste-1"); err != nil {
		t.Fatal(err)
	}
	e.postStatusPayload(t, "UserPromptSubmit", map[string]string{
		"prompt": "<pasted_content id=\"7\">\nline one\nline two\n</pasted_content id=\"7\">",
	})
	if got := e.ctrl.Sessions().List()[0].ReceivedPromptID; got != "paste-1" {
		t.Fatalf("paste receipt = %q, want paste-1", got)
	}
}

func TestSessions_ChangingPermissionModeKeepsSelectedModel(t *testing.T) {
	projects := claudeConfigDir(t)
	e := newEnv(t, waitScript)
	id, err := e.ctrl.Sessions().NewWithModel("sonnet")
	if err != nil {
		t.Fatal(err)
	}
	const resume = "c0ffee00-0000-4000-8000-000000000022"
	path := filepath.Join(projects, resume+".jsonl")
	writeTranscript(t, path, userLine("u1", "hello"))
	e.postPromptHook(t, path)
	if err := e.ctrl.Sessions().ChangePermissionMode(id, "plan"); err == nil {
		t.Fatal("changed permission mode during a turn")
	}
	e.postStatusHook(t, "Stop", path)
	if err := e.ctrl.Sessions().ChangePermissionMode(id, "plan"); err != nil {
		t.Fatal(err)
	}
	got := e.launcher.last(t)
	if got.Model != "sonnet" || got.PermissionMode != "plan" || got.Resume != resume {
		t.Fatalf("launch model = %q, mode = %q, resume = %q", got.Model, got.PermissionMode, got.Resume)
	}
}

func TestSessions_ReportsClaudePermissionMode(t *testing.T) {
	e := newEnv(t, waitScript)
	id := e.newSession(t)
	e.postStatusPayload(t, "UserPromptSubmit", map[string]string{"permission_mode": "plan"})
	e.emit.sessionChanged(t, id, "with plan mode", func(info desktop.SessionInfo) bool {
		return info.PermissionMode == "plan"
	})
	e.postStatusPayload(t, "UserPromptSubmit", map[string]string{"permission_mode": "default"})
	e.emit.sessionChanged(t, id, "with default mode", func(info desktop.SessionInfo) bool {
		return info.PermissionMode == "default"
	})
}

func writeTranscript(t *testing.T, path string, lines ...map[string]any) {
	t.Helper()
	var b strings.Builder
	for _, l := range lines {
		raw, err := json.Marshal(l)
		if err != nil {
			t.Fatal(err)
		}
		b.Write(raw)
		b.WriteByte('\n')
	}
	if err := os.WriteFile(path, []byte(b.String()), 0o600); err != nil {
		t.Fatal(err)
	}
}

func userLine(uuid, text string) map[string]any {
	return map[string]any{"type": "user", "uuid": uuid, "message": map[string]any{"content": text}}
}

func assistantLine(uuid, text string) map[string]any {
	return map[string]any{"type": "assistant", "uuid": uuid, "message": map[string]any{
		"content": []any{map[string]any{"type": "text", "text": text}},
	}}
}

func TestSessions_BashChangesJoinCompletedTool(t *testing.T) {
	projects := claudeConfigDir(t)
	e := newEnv(t, waitScript)
	id := e.newSession(t)
	path := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000007.jsonl")
	call := map[string]string{"tool_name": "Bash", "tool_use_id": "bash-1", "transcript_path": path}
	e.postStatusPayload(t, "PreBash", call)
	if err := os.WriteFile(filepath.Join(e.dir, "created.txt"), []byte("fixture"), 0o600); err != nil {
		t.Fatal(err)
	}
	e.postStatusPayload(t, "PostToolUse", call)
	tool := map[string]any{"type": "tool_use", "name": "Bash", "id": "bash-1"}
	result := map[string]any{"type": "tool_result", "tool_use_id": "bash-1"}
	writeTranscript(t, path,
		map[string]any{"type": "assistant", "uuid": "tool", "message": map[string]any{"content": []any{tool}}},
		map[string]any{"type": "user", "uuid": "result", "message": map[string]any{"content": []any{result}}},
	)
	e.emit.waitFor(t, "completed Bash with changed path", func(ev event) bool {
		batch, ok := ev.data.(desktop.ChatMessages)
		return ok && batch.SessionID == id && slices.ContainsFunc(batch.Messages, func(m transcript.Message) bool {
			return m.Completed && slices.Equal(m.ChangedPaths, []string{"created.txt"})
		})
	})
}

func TestSessions_Transcript_SendsChatAndTitle(t *testing.T) {
	projects := claudeConfigDir(t)
	e := newEnv(t, "exec cat")
	id := e.newSession(t)
	first := "가나다라마바사아자차카타파하 is a long first question that goes on"
	path := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000001.jsonl")
	answer := assistantLine("a1", "answer")
	answer["message"].(map[string]any)["model"] = "claude-opus-5-5"
	writeTranscript(t, path, userLine("u1", first), answer, userLine("u2", "second"))

	e.postPromptHook(t, path)

	chat := e.emit.waitFor(t, "chat:messages", func(ev event) bool {
		m, ok := ev.data.(desktop.ChatMessages)
		return ev.name == desktop.EventChatMessages && ok && m.SessionID == id && len(m.Messages) > 0
	}).data.(desktop.ChatMessages)
	if !chat.Replace || len(chat.Messages) != 3 || chat.Messages[1].Role != transcript.RoleAssistant {
		t.Errorf("chat:messages = %+v, want a replacing batch of 3", chat)
	}
	wantTitle := string([]rune(first)[:desktop.TitleRunes])
	e.emit.sessionChanged(t, id, "with title", func(i desktop.SessionInfo) bool { return i.Title == wantTitle })
	e.emit.sessionChanged(t, id, "with response model", func(i desktop.SessionInfo) bool {
		return i.ModelVersion == "claude-opus-5-5"
	})
	if list := e.ctrl.Sessions().List(); len(list) != 1 || list[0].Title != wantTitle {
		t.Errorf("List() = %+v, want title %q", list, wantTitle)
	}
}

func TestSessions_Transcript_SlashCommandDoesNotTitleTheTab(t *testing.T) {
	projects := claudeConfigDir(t)
	e := newEnv(t, "exec cat")
	id := e.newSession(t)
	path := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000001.jsonl")
	command := userLine("c1", "<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args></command-args>")
	writeTranscript(t, path, command, userLine("u1", "why does login loop"), assistantLine("a1", "ok"))

	e.postPromptHook(t, path)

	chat := e.emit.waitFor(t, "chat:messages", func(ev event) bool {
		m, ok := ev.data.(desktop.ChatMessages)
		return ev.name == desktop.EventChatMessages && ok && m.SessionID == id && len(m.Messages) > 0
	}).data.(desktop.ChatMessages)
	if len(chat.Messages) != 3 || chat.Messages[0].Text != "/context" {
		t.Errorf("chat:messages = %+v, want the command as the first question", chat.Messages)
	}
	e.emit.sessionChanged(t, id, "titled by the first question", func(i desktop.SessionInfo) bool {
		return i.Title == "why does login loop"
	})
}

func TestSessions_Transcript_TitlesTheTabWithClaudesAITitle(t *testing.T) {
	projects := claudeConfigDir(t)
	e := newEnv(t, "exec cat")
	id := e.newSession(t)
	path := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000001.jsonl")
	aiTitle := map[string]any{"type": "ai-title", "aiTitle": "  Fix the login redirect  ", "sessionId": "c0ffee00"}
	writeTranscript(t, path, userLine("u1", "please look at why login loops"), assistantLine("a1", "ok"), aiTitle)

	e.postPromptHook(t, path)

	chat := e.emit.waitFor(t, "chat:messages", func(ev event) bool {
		m, ok := ev.data.(desktop.ChatMessages)
		return ev.name == desktop.EventChatMessages && ok && m.SessionID == id && len(m.Messages) > 0
	}).data.(desktop.ChatMessages)
	if got := messageIDs(chat.Messages); !slices.Equal(got, []string{"u1:0", "a1:0"}) {
		t.Errorf("chat:messages IDs = %v, want only the conversation", got)
	}
	e.emit.sessionChanged(t, id, "with the AI title", func(i desktop.SessionInfo) bool {
		return i.Title == "Fix the login redirect"
	})
}

func TestSessions_Transcript_LaterAITitleReplacesTheMessageTitle(t *testing.T) {
	projects := claudeConfigDir(t)
	e := newEnv(t, "exec cat")
	id := e.newSession(t)
	path := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000002.jsonl")
	lines := []map[string]any{userLine("u1", "please look at why login loops")}
	writeTranscript(t, path, lines...)
	e.postPromptHook(t, path)
	e.emit.sessionChanged(t, id, "with the message title", func(i desktop.SessionInfo) bool {
		return i.Title == "please look at why login loops"
	})

	long := strings.Repeat("가", desktop.TitleRunes+5)
	lines = append(lines, map[string]any{"type": "ai-title", "aiTitle": long, "sessionId": "c0ffee00"})
	writeTranscript(t, path, lines...)
	clipped := strings.Repeat("가", desktop.TitleRunes)
	e.emit.sessionChanged(t, id, "with the clipped AI title", func(i desktop.SessionInfo) bool {
		return i.Title == clipped
	})

	lines = append(lines, userLine("u2", "and the logout page"), assistantLine("a2", "done"))
	writeTranscript(t, path, lines...)
	e.emit.waitFor(t, "chat:messages with a2", func(ev event) bool {
		m, ok := ev.data.(desktop.ChatMessages)
		return ok && m.SessionID == id && slices.Contains(messageIDs(m.Messages), "a2:0")
	})
	if list := e.ctrl.Sessions().List(); len(list) != 1 || list[0].Title != clipped {
		t.Errorf("title after more messages = %+v, want the AI title kept", list)
	}
}

func messageIDs(msgs []transcript.Message) []string {
	ids := make([]string, len(msgs))
	for i, m := range msgs {
		ids[i] = m.ID
	}
	return ids
}

func TestSessions_Messages_KeepsTheCurrentConversation(t *testing.T) {
	projects := claudeConfigDir(t)
	e := newEnv(t, "exec cat")
	id := e.newSession(t)
	s := e.ctrl.Sessions()

	if msgs, err := s.Messages(id); err != nil || msgs == nil || len(msgs) != 0 {
		t.Fatalf("Messages(new session) = %v, %v; want an empty non-nil slice", msgs, err)
	}

	first := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000001.jsonl")
	writeTranscript(t, first, userLine("u1", "hello"), assistantLine("a1", "hi"))
	e.postPromptHook(t, first)
	waitMessages := func(want ...string) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for {
			msgs, err := s.Messages(id)
			if err != nil {
				t.Fatalf("Messages: %v", err)
			}
			got := messageIDs(msgs)
			if slices.Equal(got, want) {
				return
			}
			// chat updates the view before it emits, so wait for the next event.
			select {
			case <-e.emit.more:
			case <-time.After(time.Until(deadline)):
				t.Fatalf("Messages IDs = %v, want %v", got, want)
			}
		}
	}
	waitMessages("u1:0", "a1:0")

	// A growing file sends an appending batch.
	writeTranscript(t, first, userLine("u1", "hello"), assistantLine("a1", "hi"), userLine("u2", "more"))
	waitMessages("u1:0", "a1:0", "u2:0")
	e.postStatusPayload(t, "SessionEnd", map[string]string{"reason": "clear", "transcript_path": first})
	waitMessages()
	e.postStatusPayload(t, "Stop", map[string]string{"transcript_path": first})
	if e.ctrl.Sessions().List()[0].CanFork {
		t.Fatal("a late hook restored the cleared transcript")
	}

	// A new transcript replaces the conversation.
	second := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000002.jsonl")
	writeTranscript(t, second, userLine("u9", "other"))
	e.postStatusPayload(t, "SessionStart", map[string]string{"source": "resume", "transcript_path": second, "permission_mode": "plan"})
	if got := e.ctrl.Sessions().List()[0].PermissionMode; got != "" {
		t.Fatalf("unmatched SessionStart changed the permission mode to %q", got)
	}
	e.postStatusPayload(t, "SessionStart", map[string]string{"source": "clear", "transcript_path": second})
	waitMessages("u9:0")

	// Claude may omit SessionStart after /clear. The next prompt's hook
	// still switches the chat to the new transcript.
	third := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000003.jsonl")
	writeTranscript(t, third, userLine("u10", "first prompt after clear"))
	e.postPromptHook(t, third)
	waitMessages("u10:0")

	// The clear hook can arrive before Claude creates the new log file.
	fourth := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000004.jsonl")
	e.postStatusPayload(t, "SessionStart", map[string]string{"source": "clear", "transcript_path": fourth})
	waitMessages()
	writeTranscript(t, fourth, userLine("u11", "first prompt in the new file"))
	waitMessages("u11:0")
}

func TestSessions_ChangeModelBeforeFirstTurn(t *testing.T) {
	e := newEnv(t, waitScript)
	id := e.newSession(t)
	if err := e.ctrl.Sessions().ChangeModel(id, "haiku", "high", false); err != nil {
		t.Fatal(err)
	}
	launch := e.launcher.last(t)
	if launch.Model != "haiku" || launch.Effort != "high" || launch.Resume != "" {
		t.Fatalf("unexpected model or resume ID: %q %q", launch.Model, launch.Resume)
	}
	if list := e.ctrl.Sessions().List(); len(list) != 1 || list[0].SessionID != id {
		t.Fatal("model change did not keep the same tab")
	}
}

func TestSessions_ComposerDiscoveryUsesClaudeRootsAndSafeFileNames(t *testing.T) {
	config := t.TempDir()
	t.Setenv("CLAUDE_CONFIG_DIR", config)
	e := newEnv(t, waitScript)
	id := e.newSession(t)
	for file, content := range map[string]string{
		filepath.Join(config, "skills", "order-check", "SKILL.md"):  "---\ndescription: Check an order\n---\n",
		filepath.Join(config, "skills", "hidden-skill", "SKILL.md"): "---\nuser-invocable: false\n---\n",
		filepath.Join(e.dir, ".claude", "commands", "lookup.md"):    "---\ndescription: Look up a file\n---\n",
		filepath.Join(e.dir, "orders.txt"):                          "fixture",
		filepath.Join(e.dir, ".env"):                                "fixture",
		filepath.Join(e.dir, "orders.key"):                          "fixture",
	} {
		if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(filepath.Join(config, "skills"), filepath.Join(e.dir, "outside")); err != nil {
		t.Fatal(err)
	}
	catalog, err := e.ctrl.Sessions().CommandCatalog(id)
	if err != nil {
		t.Fatal(err)
	}
	want := []desktop.ComposerCommand{
		{Name: "lookup", Kind: "command", Description: "Look up a file"},
		{Name: "order-check", Kind: "skill", Description: "Check an order"},
	}
	if !slices.Equal(catalog, want) {
		t.Fatalf("catalog = %v, want %v", catalog, want)
	}
	files, err := e.ctrl.Sessions().SearchFiles(id, "")
	if err != nil || !slices.Equal(files, []string{"orders.txt"}) {
		t.Fatalf("files = %v, err = %v", files, err)
	}
}

func TestSessions_ChangeModelResumesCompletedTurnInSameTab(t *testing.T) {
	projects := claudeConfigDir(t)
	e := newEnv(t, waitScript)
	id := e.newSession(t)
	const resume = "c0ffee00-0000-4000-8000-000000000002"
	path := filepath.Join(projects, resume+".jsonl")
	writeTranscript(t, path, userLine("u1", "hello"))
	e.postPromptHook(t, path)
	if err := e.ctrl.Sessions().ChangeModel(id, "haiku", "medium", false); err == nil {
		t.Fatal("changed the model while Claude was working")
	}
	e.postStatusHook(t, "Stop", path)
	if err := e.ctrl.Sessions().ChangeModel(id, "opus", "medium", true); err != nil {
		t.Fatal(err)
	}
	launch := e.launcher.last(t)
	if launch.Model != "opus" || launch.Resume != resume {
		t.Fatalf("unexpected model or resume ID: %q %q", launch.Model, launch.Resume)
	}
	raw, err := os.ReadFile(launch.SettingsPath)
	if err != nil {
		t.Fatal(err)
	}
	var settings map[string]json.RawMessage
	if err := json.Unmarshal(raw, &settings); err != nil {
		t.Fatal(err)
	}
	if string(settings["fastMode"]) != "true" {
		t.Fatal("fast mode was not passed to Claude")
	}
	if list := e.ctrl.Sessions().List(); len(list) != 1 || list[0].SessionID != id {
		t.Fatal("the conversation moved to another tab")
	}
	encoded, err := json.Marshal(e.ctrl.Sessions().List()[0])
	if err != nil {
		t.Fatal(err)
	}
	var info map[string]json.RawMessage
	if err := json.Unmarshal(encoded, &info); err != nil {
		t.Fatal(err)
	}
	if string(info["fast_mode_requested"]) != "true" {
		t.Fatal("a newly mounted chat cannot see the fast mode request")
	}
}

func TestSessions_ForkStartsAnotherTabWithTheOriginalConversation(t *testing.T) {
	projects := claudeConfigDir(t)
	e := newEnv(t, waitScript)
	source := e.newSession(t)
	const resume = "c0ffee00-0000-4000-8000-000000000002"
	path := filepath.Join(projects, resume+".jsonl")
	writeTranscript(t, path, userLine("u1", "hello"))
	e.postPromptHook(t, path)
	if _, err := e.ctrl.Sessions().Fork(source); err == nil {
		t.Fatal("forked a working conversation")
	}
	e.postStatusHook(t, "Stop", path)
	fork, err := e.ctrl.Sessions().Fork(source)
	if err != nil {
		t.Fatal(err)
	}
	if launch := e.launcher.last(t); !launch.Fork || launch.Resume != resume {
		t.Fatalf("launch = fork %t, resume %q", launch.Fork, launch.Resume)
	}
	if fork == source || len(e.ctrl.Sessions().List()) != 2 {
		t.Fatal("fork did not preserve the original tab")
	}
}

func forkThroughFixture(t *testing.T, e *env, projects string) (string, string) {
	t.Helper()
	source := e.newSession(t)
	path := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000002.jsonl")
	answer, later := assistantLine("a1", "selected"), userLine("u2", "after boundary")
	answer["parentUuid"], later["parentUuid"] = "u1", "a1"
	writeTranscript(t, path, userLine("u1", "root"), answer, later)
	e.postPromptHook(t, path)
	e.postStatusHook(t, "Stop", path)
	return source, path
}

func TestSessions_ForkThroughRejectsUnknownAnswerWithoutLeavingFiles(t *testing.T) {
	projects := claudeConfigDir(t)
	e := newEnv(t, waitScript)
	source, path := forkThroughFixture(t, e, projects)
	if _, err := e.ctrl.Sessions().ForkThrough(source, "missing:0"); err == nil {
		t.Fatal("opened a checkpoint for an unknown answer")
	}
	if tabs := e.ctrl.Sessions().List(); len(tabs) != 1 || tabs[0].SessionID != source {
		t.Fatal("an invalid checkpoint altered the original tab")
	}
	if files, err := os.ReadDir(projects); err != nil || len(files) != 1 || files[0].Name() != filepath.Base(path) {
		t.Fatalf("invalid checkpoint left files behind: %v, %v", files, err)
	}
}

func TestSessions_ForkThroughResumesASeparateCheckpoint(t *testing.T) {
	projects := claudeConfigDir(t)
	stored := openSessions(t)
	e := newSavedEnv(t, waitScript, stored)
	source, path := forkThroughFixture(t, e, projects)
	checkpoint, err := e.ctrl.Sessions().ForkThrough(source, "a1:0")
	if err != nil {
		t.Fatal(err)
	}
	launch := e.launcher.last(t)
	data, err := os.ReadFile(filepath.Join(projects, launch.Resume+".jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if checkpoint == source || launch.Fork || !strings.Contains(string(data), "selected") || strings.Contains(string(data), "after boundary") {
		t.Fatal("Claude did not resume a separate selected checkpoint")
	}
	if original, err := os.ReadFile(path); err != nil || !strings.Contains(string(original), "after boundary") {
		t.Fatal("the source conversation changed")
	}
	if err := e.ctrl.Close(closeCtx(t)); err != nil {
		t.Fatal(err)
	}
	restarted := newSavedEnv(t, waitScript, stored)
	if err := restarted.ctrl.Restore(load(t, stored)); err != nil {
		t.Fatal(err)
	}
	if err := restarted.ctrl.Sessions().Reopen(checkpoint); err != nil {
		t.Fatal(err)
	}
	if reopened := restarted.launcher.last(t); reopened.Resume != launch.Resume || reopened.Fork {
		t.Fatal("reopen did not resume the saved checkpoint")
	}
}

func TestSessions_Reopen_ResumesLastTranscript(t *testing.T) {
	tests := []struct {
		name       string
		file       string
		wantResume string
	}{
		{"uuid name", "c0ffee00-0000-4000-8000-000000000002.jsonl", "c0ffee00-0000-4000-8000-000000000002"},
		{"other name", "notes.jsonl", ""},
		{"no transcript", "", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			projects := claudeConfigDir(t)
			e := newEnv(t, waitScript)
			id := e.newSession(t)
			if tt.file != "" {
				path := filepath.Join(projects, tt.file)
				writeTranscript(t, path, userLine("u1", "hello"))
				e.postPromptHook(t, path)
			}
			e.exit(t, id)
			first := e.launcher.last(t)

			if err := e.ctrl.Sessions().Reopen(id); err != nil {
				t.Fatalf("Reopen() error = %v", err)
			}

			second := e.launcher.last(t)
			if n := len(e.launcher.launched()); n != 2 {
				t.Fatalf("agent launched %d times, want 2", n)
			}
			if second.Resume != tt.wantResume || second.Dir != e.dir || second.Token == first.Token {
				t.Errorf("relaunch = {Resume:%q Dir:%q}, want {Resume:%q Dir:%q} and a new token",
					second.Resume, second.Dir, tt.wantResume, e.dir)
			}
			e.emit.waitFor(t, "output of the reopened agent", func(event) bool {
				return strings.Count(e.emit.output(t, id), "ready") == 2
			})
			if list := e.ctrl.Sessions().List(); len(list) != 1 || list[0].SessionID != id || list[0].Status == session.StatusExited {
				t.Errorf("List() after Reopen = %+v, want %s running", list, id)
			}
		})
	}
}

func TestSessions_Reopen_OnlyExitedSessions(t *testing.T) {
	e := newEnv(t, waitScript)
	id := e.newSession(t)

	if err := e.ctrl.Sessions().Reopen(id); !errors.Is(err, desktop.ErrNotExited) {
		t.Errorf("Reopen(running) error = %v, want ErrNotExited", err)
	}
	if n := len(e.launcher.launched()); n != 1 {
		t.Errorf("agent launched %d times, want 1", n)
	}
}

func TestSessions_Reopen_RefreshesWarnings(t *testing.T) {
	e := newEnv(t, waitScript)
	id := e.newSession(t)
	e.exit(t, id)
	if err := os.MkdirAll(filepath.Join(e.dir, ".claude"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(e.dir, ".claude", "settings.json"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}

	if err := e.ctrl.Sessions().Reopen(id); err != nil {
		t.Fatalf("Reopen() error = %v", err)
	}

	want := []string{filepath.Join(".claude", "settings.json")}
	e.emit.sessionChanged(t, id, "with new warnings", func(i desktop.SessionInfo) bool {
		return i.Status == desktop.StatusIdle && slices.Equal(i.Warnings, want)
	})
}

func TestSessions_Reopen_FailureKeepsExitedTab(t *testing.T) {
	e := newEnv(t, waitScript)
	id := e.newSession(t)
	e.exit(t, id)
	e.launcher.err = errors.New("no agent")

	if err := e.ctrl.Sessions().Reopen(id); err == nil {
		t.Fatal("Reopen() error = nil, want the start error")
	}
	if list := e.ctrl.Sessions().List(); len(list) != 1 || list[0].Status != session.StatusExited {
		t.Errorf("List() = %+v, want %s exited", list, id)
	}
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

// connect opens an MCP client to the server of launch cfg with the token
// the agent was given.
func connect(t *testing.T, cfg session.LaunchConfig) *mcp.ClientSession {
	t.Helper()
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

func TestSessions_Canvas_KeepsSessionsApart(t *testing.T) {
	e := newEnv(t, "exec cat")
	a := e.newSession(t)
	b := e.newSession(t)
	cs := connect(t, e.launcher.launched()[0])

	res, err := cs.CallTool(t.Context(), &mcp.CallToolParams{Name: "render_ui", Arguments: map[string]any{
		"surface_id": "chart", "kind": "vega-lite", "payload": map[string]any{"mark": "bar"},
	}})
	if err != nil || res.IsError {
		t.Fatalf("render_ui = %+v, %v", res, err)
	}

	ev := e.emit.waitFor(t, "surface:changed", func(ev event) bool { return ev.name == canvas.EventSurfaceChanged })
	if got := ev.data.(canvas.SurfaceChanged); got.SessionID != a || got.Surface.ID != "chart" {
		t.Errorf("surface:changed = {%q %q}, want {%q chart}", got.SessionID, got.Surface.ID, a)
	}
	svc := canvas.NewService(e.ctrl)
	if got, err := svc.Surfaces(a); err != nil || len(got) != 1 {
		t.Errorf("Surfaces(a) = %d, %v; want 1 surface", len(got), err)
	}
	if got, err := svc.Surfaces(b); err != nil || len(got) != 0 {
		t.Errorf("Surfaces(b) = %d, %v; want none", len(got), err)
	}
}

func TestController_Form_WithoutPendingRequest(t *testing.T) {
	e := newEnv(t, "exec cat")
	id := e.newSession(t)

	err := e.ctrl.Submit(desktop.FormSubmit{SessionID: id, SurfaceID: "deploy", Revision: 1, Values: map[string]any{}})
	if !errors.Is(err, mcpserver.ErrNoPendingInput) {
		t.Errorf("Submit() without request error = %v, want ErrNoPendingInput", err)
	}
	if err := e.ctrl.Cancel(desktop.FormCancel{SessionID: id, SurfaceID: "deploy", Revision: 1}); !errors.Is(err, mcpserver.ErrNoPendingInput) {
		t.Errorf("Cancel() without request error = %v, want ErrNoPendingInput", err)
	}

	want := desktop.FormRejected{SessionID: id, SurfaceID: "deploy", Revision: 1}
	var got []desktop.FormRejected
	for _, ev := range e.emit.events() {
		if ev.name == desktop.EventFormRejected {
			r, _ := ev.data.(desktop.FormRejected)
			got = append(got, r)
		}
	}
	if len(got) != 2 || got[0] != want || got[1] != want {
		t.Errorf("form:rejected events = %+v, want two of %+v", got, want)
	}
}

func TestController_Form_UnknownSessionIsRejected(t *testing.T) {
	e := newEnv(t, "exec cat")

	err := e.ctrl.Submit(desktop.FormSubmit{SessionID: "missing", SurfaceID: "deploy", Revision: 2})
	if err == nil {
		t.Fatal("Submit() for an unknown session error = nil, want error")
	}
	ev := e.emit.waitFor(t, "form:rejected", func(ev event) bool { return ev.name == desktop.EventFormRejected })
	if want := (desktop.FormRejected{SessionID: "missing", SurfaceID: "deploy", Revision: 2}); ev.data != want {
		t.Errorf("form:rejected = %+v, want %+v", ev.data, want)
	}
}

func TestController_Form_EndsRequestInput(t *testing.T) {
	tests := []struct {
		name       string
		end        func(c *desktop.Controller, sessionID, id string, rev uint64) error
		wantStatus mcpserver.InputStatus
		wantValues map[string]any
	}{
		{
			name: "submit",
			end: func(c *desktop.Controller, sessionID, id string, rev uint64) error {
				return c.Submit(desktop.FormSubmit{SessionID: sessionID, SurfaceID: id, Revision: rev, Values: map[string]any{"env": "prod"}})
			},
			wantStatus: mcpserver.InputSubmitted,
			wantValues: map[string]any{"env": "prod"},
		},
		{
			name: "cancel",
			end: func(c *desktop.Controller, sessionID, id string, rev uint64) error {
				return c.Cancel(desktop.FormCancel{SessionID: sessionID, SurfaceID: id, Revision: rev})
			},
			wantStatus: mcpserver.InputCancelled,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t, "exec cat")
			id := e.newSession(t)
			atClose := surfacesAtInputClosed(e, id)
			done := requestInput(t, connect(t, e.launcher.last(t)))
			form := e.emit.waitFor(t, "surface:changed", func(ev event) bool {
				return ev.name == canvas.EventSurfaceChanged
			}).data.(canvas.SurfaceChanged).Surface

			if err := tt.end(e.ctrl, id, form.ID, form.Revision); err != nil {
				t.Fatalf("ending the form error = %v", err)
			}
			status, values := inputResult(t, done)
			if status != tt.wantStatus {
				t.Errorf("result status = %q, want %q", status, tt.wantStatus)
			}
			if tt.wantValues != nil && values["env"] != tt.wantValues["env"] {
				t.Errorf("result values = %v, want %v", values, tt.wantValues)
			}
			want := desktop.InputClosed{SessionID: id, SurfaceID: form.ID, Revision: form.Revision, Status: tt.wantStatus}
			e.emit.waitFor(t, "input:closed", func(ev event) bool {
				c, ok := ev.data.(desktop.InputClosed)
				return ev.name == desktop.EventInputClosed && ok && c == want
			})
			// The store ends the form before input:closed, so a reload shows it ended.
			assertEndedForm(t, <-atClose, surface.InputState(tt.wantStatus), form.Revision)
			// An accepted form action is not also reported as rejected.
			assertNoRejection(t, e.emit)
		})
	}
}

// surfacesAtInputClosed returns what a reload of session id would show at the
// moment input:closed is emitted.
func surfacesAtInputClosed(e *env, id string) <-chan []surface.Surface {
	atClose := make(chan []surface.Surface, 1)
	e.emit.mu.Lock()
	defer e.emit.mu.Unlock()
	e.emit.onEmit = func(ev event) {
		if ev.name == desktop.EventInputClosed {
			got, _ := canvas.NewService(e.ctrl).Surfaces(id)
			atClose <- got
		}
	}
	return atClose
}

func assertNoRejection(t *testing.T, e *emitter) {
	t.Helper()
	for _, ev := range e.events() {
		if ev.name == desktop.EventFormRejected {
			t.Errorf("form:rejected after an accepted form action: %+v", ev.data)
		}
	}
}

func assertEndedForm(t *testing.T, got []surface.Surface, want surface.InputState, rev uint64) {
	t.Helper()
	if len(got) != 1 {
		t.Fatalf("Surfaces() at input:closed = %+v, want the form", got)
	}
	if got[0].Input != want || got[0].Revision != rev {
		t.Errorf("stored form = {Input:%q Revision:%d}, want {%s %d}", got[0].Input, got[0].Revision, want, rev)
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

func TestMarshalError_MarksShutdownErrors(t *testing.T) {
	e := newEnv(t, "exec cat")
	if err := e.ctrl.Close(closeCtx(t)); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
	_, err := e.ctrl.Sessions().New()
	if got := string(desktop.MarshalError(err)); got != `{"code":"closed"}` {
		t.Errorf("MarshalError(New after Close) = %s, want {\"code\":\"closed\"}", got)
	}
}

func TestMarshalError_GivesUserErrorsACode(t *testing.T) {
	e := newEnv(t, "exec cat")
	tests := []struct {
		name string
		call func() error
		want string
	}{
		{"unknown session", func() error { return e.ctrl.Sessions().Close("nope") }, `{"code":"unknown_session"}`},
		{"unsupported model", func() error { _, err := e.ctrl.Sessions().NewWithModel("gpt"); return err }, `{"code":"unsupported_model"}`},
		{"fast mode needs opus", func() error { return e.ctrl.Sessions().ChangeModel("nope", "sonnet", "", true) }, `{"code":"fast_mode_needs_opus"}`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := string(desktop.MarshalError(tt.call())); got != tt.want {
				t.Errorf("MarshalError() = %s, want %s", got, tt.want)
			}
		})
	}
}

// The frontend picks its text by these codes (frontend/src/errors.ts), so
// every sentinel a binding can return keeps its code even when wrapped.
func TestMarshalError_KeepsTheCodeOfEverySentinel(t *testing.T) {
	tests := []struct {
		err  error
		code string
	}{
		{desktop.ErrClosed, "closed"},
		{desktop.ErrUnknownSession, "unknown_session"},
		{desktop.ErrNotRunning, "not_running"},
		{desktop.ErrNotExited, "not_exited"},
		{desktop.ErrTooManySessions, "too_many_sessions"},
		{desktop.ErrInvalidSize, "invalid_size"},
		{desktop.ErrInvalidText, "invalid_text"},
		{desktop.ErrRestore, "restore_failed"},
		{desktop.ErrLoginRequired, "login_required"},
		{desktop.ErrLoginNotRunning, "login_not_running"},
		{desktop.ErrMCPApprovalRequired, "mcp_approval_required"},
		{desktop.ErrUnknownMCPServer, "unknown_mcp_server"},
		{desktop.ErrFolderTrustRequired, "folder_trust_required"},
		{desktop.ErrFolderTrustUnavailable, "folder_trust_unavailable"},
		{claudetrust.ErrInvalidConfig, "claude_config_invalid"},
		{mcpapproval.ErrInvalidConfig, "mcp_config_invalid"},
		{mcpapproval.ErrInvalidApprovals, "mcp_approvals_invalid"},
		{session.ErrInvalidLoginCode, "invalid_login_code"},
		{session.ErrAgentNotFound, "agent_not_found"},
		{session.ErrMCPServerNameTaken, "mcp_name_taken"},
		{workdir.ErrUnsafe, "unsafe_workdir"},
	}
	for _, tt := range tests {
		t.Run(tt.code, func(t *testing.T) {
			err := fmt.Errorf("session s1: %w", tt.err)
			want := fmt.Sprintf(`{"code":%q}`, tt.code)
			if got := string(desktop.MarshalError(err)); got != want {
				t.Errorf("MarshalError(%v) = %s, want %s", err, got, want)
			}
		})
	}
}

func TestMarshalError_LeavesUncodedErrorsToDefault(t *testing.T) {
	err := errors.New("internal failure")
	if got := desktop.MarshalError(err); got != nil {
		t.Errorf("MarshalError(%v) = %s, want nil (default marshaling)", err, got)
	}
}

func TestSessions_AfterClose_RefuseWithErrClosed(t *testing.T) {
	e := newEnv(t, "exec cat")
	id := e.newSession(t)
	if err := e.ctrl.Close(closeCtx(t)); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	s, term := e.ctrl.Sessions(), e.ctrl.Terminal()
	_, msgErr := s.Messages(id)
	for name, err := range map[string]error{
		"Close":    s.Close(id),
		"Reopen":   s.Reopen(id),
		"Send":     s.Send(id, "hi"),
		"Messages": msgErr,
		"Write":    term.Write(id, "x"),
		"Resize":   term.Resize(id, 80, 24),
	} {
		if !errors.Is(err, desktop.ErrClosed) {
			t.Errorf("%s after Close error = %v, want ErrClosed", name, err)
		}
	}
}

func TestController_Close_EndsEverySession(t *testing.T) {
	e := newEnv(t, "exec cat")
	a, b := e.newSession(t), e.newSession(t)

	if err := e.ctrl.Close(closeCtx(t)); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	for _, cfg := range e.launcher.launched() {
		if _, err := os.Stat(cfg.MCPConfigPath); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("MCP config after Close: stat error = %v, want not exist", err)
		}
	}
	for _, id := range []string{a, b} {
		e.emit.waitStatus(t, id, desktop.StatusClosed)
	}
	if _, err := e.ctrl.Sessions().New(); !errors.Is(err, desktop.ErrClosed) {
		t.Errorf("New() after Close error = %v, want ErrClosed", err)
	}
}

func TestController_Close_WaitsForRunningNew(t *testing.T) {
	e := newEnv(t, "exec cat")
	entered, release := e.gated()
	defer release()
	started := e.newAsync()
	wait(t, "agent launch", entered)

	id := startingID(t, e)

	closed := make(chan error, 1)
	go func() { closed <- e.ctrl.Close(closeCtx(t)) }()
	// Close marks the controller closed before it reports the tab closed, so
	// the start attaches only after Close took over.
	e.emit.waitStatus(t, id, desktop.StatusClosed)
	release()

	if err := wait(t, "Close", closed); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
	if r := wait(t, "New", started); !errors.Is(r.err, desktop.ErrClosed) {
		t.Errorf("New() during Close error = %v, want ErrClosed", r.err)
	}
	assertRemoved(t, e.launcher.last(t).MCPConfigPath)
}

func TestController_Close_TimedOutNewStopsItsSession(t *testing.T) {
	e := newEnv(t, "exec cat")
	entered, release := e.gated()
	defer release()
	started := e.newAsync()
	wait(t, "agent launch", entered)

	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if err := e.ctrl.Close(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Close() error = %v, want deadline exceeded", err)
	}
	release()

	if r := wait(t, "New", started); !errors.Is(r.err, desktop.ErrClosed) {
		t.Errorf("New() after Close error = %v, want ErrClosed", r.err)
	}
	assertRemoved(t, e.launcher.last(t).MCPConfigPath)
	if list := e.ctrl.Sessions().List(); len(list) != 0 {
		t.Errorf("List() after Close = %+v, want none", list)
	}
}

// startingID returns the session_id of the only tab, which is still
// starting.
func startingID(t *testing.T, e *env) string {
	t.Helper()
	list := e.ctrl.Sessions().List()
	if len(list) != 1 {
		t.Fatalf("List() = %+v, want one starting session", list)
	}
	return list[0].SessionID
}

func TestController_Close_WaitsForStartOfClosedTab(t *testing.T) {
	e := newEnv(t, "exec cat")
	entered, release := e.gated()
	defer release()
	started := e.newAsync()
	wait(t, "agent launch", entered)
	if err := e.ctrl.Sessions().Close(startingID(t, e)); err != nil {
		t.Fatalf("Sessions().Close() error = %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if err := e.ctrl.Close(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Close() during a start error = %v, want deadline exceeded", err)
	}
	release()

	if r := wait(t, "New", started); !errors.Is(r.err, desktop.ErrClosed) {
		t.Errorf("New() after Close error = %v, want ErrClosed", r.err)
	}
	if err := e.ctrl.Close(closeCtx(t)); err != nil {
		t.Fatalf("second Close() error = %v", err)
	}
	assertRemoved(t, e.launcher.last(t).MCPConfigPath)
}

func TestController_Close_TimedOutStartStillEndsRunningSessions(t *testing.T) {
	e := newEnv(t, "exec cat")
	running := e.newSession(t)
	entered, release := e.gatedAt(2)
	defer release()
	started := e.newAsync()
	wait(t, "agent launch", entered)

	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := e.ctrl.Close(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Close() during a start error = %v, want deadline exceeded", err)
	}

	assertRemoved(t, e.launcher.launched()[0].MCPConfigPath)
	e.emit.waitStatus(t, running, desktop.StatusClosed)
	release()
	if r := wait(t, "New", started); !errors.Is(r.err, desktop.ErrClosed) {
		t.Errorf("New() after Close error = %v, want ErrClosed", r.err)
	}
}
