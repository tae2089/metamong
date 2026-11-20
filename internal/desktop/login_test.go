package desktop_test

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/doodlincorp/metamong/internal/desktop"
	"github.com/doodlincorp/metamong/internal/session"
)

// authLauncher runs agents like launcher and answers "claude auth" with a
// fake claude script.
type authLauncher struct {
	*launcher
	auth session.ClaudeCode
}

func (a authLauncher) Command(c session.LaunchConfig) (*exec.Cmd, error) {
	return a.launcher.Command(c)
}

// fakeAuthScript is logged in while the file "logged-in" next to it exists.
// Its status check takes a second while the file "slow-status" exists.
// Its login prints a login URL, counts its runs in "logins", and logs in
// after it reads a code, saving the code in "code".
const fakeAuthScript = `#!/bin/sh
here=$(dirname "$0")
case "$1 $2" in
"auth status")
  [ -e "$here/slow-status" ] && sleep 1
  [ -e "$here/logged-in" ] && exit 0; exit 1 ;;
"auth login")
  echo run >> "$here/logins"
  echo 'Opening browser to sign in…'
  echo 'If the browser did not open, visit: https://claude.com/cai/oauth/authorize?state=test-only'
  printf 'Paste code here if prompted > '
  read code || exit 1
  printf '%s' "$code" > "$here/code"
  [ "$code" = rejected ] && exit 1
  touch "$here/logged-in"
  ;;
*) exit 9 ;;
esac
`

type authEnv struct {
	*env
	authDir string
}

func newAuthEnv(t *testing.T, loggedIn bool) *authEnv {
	t.Helper()
	authDir := t.TempDir()
	claude := filepath.Join(authDir, "claude")
	if err := os.WriteFile(claude, []byte(fakeAuthScript), 0o700); err != nil {
		t.Fatal(err)
	}
	if loggedIn {
		if err := os.WriteFile(filepath.Join(authDir, "logged-in"), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	e := &env{dir: t.TempDir(), emit: newEmitter(), launcher: &launcher{script: waitScript}}
	e.ctrl = desktop.NewController(desktop.Config{
		Launcher: authLauncher{launcher: e.launcher, auth: session.ClaudeCode{Path: claude}},
		Emitter:  e.emit,
		Dir:      e.dir,
	})
	t.Cleanup(func() {
		if err := e.ctrl.Close(closeCtx(t)); err != nil {
			t.Errorf("Close() error = %v", err)
		}
	})
	return &authEnv{env: e, authDir: authDir}
}

func (a authLauncher) LoggedIn(ctx context.Context, dir string) (bool, error) {
	return a.auth.LoggedIn(ctx, dir)
}

func (a authLauncher) Login(ctx context.Context, dir string, onURL func(string)) (*session.Login, error) {
	return a.auth.Login(ctx, dir, onURL)
}

func (e *authEnv) waitLogin(t *testing.T, state string) {
	t.Helper()
	e.emit.waitFor(t, "login:changed "+state, func(ev event) bool {
		c, ok := ev.data.(desktop.LoginChanged)
		return ev.name == desktop.EventLoginChanged && ok && c.State == state
	})
}

func (e *authEnv) waitURL(t *testing.T) {
	t.Helper()
	e.emit.waitFor(t, "login URL", func(ev event) bool {
		c, ok := ev.data.(desktop.LoginChanged)
		return ok && c.URL != ""
	})
}

func (e *authEnv) logins(t *testing.T) int {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(e.authDir, "logins"))
	if errors.Is(err, os.ErrNotExist) {
		return 0
	}
	if err != nil {
		t.Fatal(err)
	}
	return strings.Count(string(raw), "run\n")
}

func TestLogin_NewRefusesWithoutLogin(t *testing.T) {
	e := newAuthEnv(t, false)
	s := e.ctrl.Sessions()
	if _, err := s.New(); !errors.Is(err, desktop.ErrLoginRequired) {
		t.Fatalf("New() error = %v, want ErrLoginRequired", err)
	}
	if n := len(e.launcher.launched()); n != 0 {
		t.Errorf("agent launched %d times, want 0", n)
	}
	if list := s.List(); len(list) != 0 {
		t.Errorf("List() = %+v, want none", list)
	}
}

func TestLogin_ReopenRefusesWithoutLogin(t *testing.T) {
	e := newAuthEnv(t, true)
	id := e.newSession(t)
	e.exit(t, id)
	if err := os.Remove(filepath.Join(e.authDir, "logged-in")); err != nil {
		t.Fatal(err)
	}
	if err := e.ctrl.Sessions().Reopen(id); !errors.Is(err, desktop.ErrLoginRequired) {
		t.Fatalf("Reopen() error = %v, want ErrLoginRequired", err)
	}
	if n := len(e.launcher.launched()); n != 1 {
		t.Errorf("agent launched %d times, want 1", n)
	}
}

func TestLogin_SettingsChangeRefusesWithoutLogin(t *testing.T) {
	projects := claudeConfigDir(t)
	e := newAuthEnv(t, true)
	id := e.newSession(t)
	path := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000031.jsonl")
	writeTranscript(t, path, userLine("u1", "hello"))
	e.postPromptHook(t, path)
	e.postStatusHook(t, "Stop", path)
	if err := os.Remove(filepath.Join(e.authDir, "logged-in")); err != nil {
		t.Fatal(err)
	}
	if err := e.ctrl.Sessions().ChangePermissionMode(id, "plan"); !errors.Is(err, desktop.ErrLoginRequired) {
		t.Fatalf("ChangePermissionMode() error = %v, want ErrLoginRequired", err)
	}
	if n := len(e.launcher.launched()); n != 1 {
		t.Errorf("agent launched %d times, want 1", n)
	}
	if list := e.ctrl.Sessions().List(); len(list) != 1 || list[0].Status == session.StatusExited {
		t.Errorf("List() = %+v, want the session still running", list)
	}
}

func TestLogin_StatusFollowsClaude(t *testing.T) {
	e := newAuthEnv(t, false)
	if in, err := e.ctrl.Sessions().LoginStatus(); err != nil || in {
		t.Fatalf("LoginStatus() = %v, %v; want false, nil", in, err)
	}
	if err := os.WriteFile(filepath.Join(e.authDir, "logged-in"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if in, err := e.ctrl.Sessions().LoginStatus(); err != nil || !in {
		t.Fatalf("LoginStatus() = %v, %v; want true, nil", in, err)
	}
}

// A launcher that cannot check the login never blocks a session.
func TestLogin_LaunchersWithoutLoginNeverAsk(t *testing.T) {
	e := newEnv(t, waitScript)
	if in, err := e.ctrl.Sessions().LoginStatus(); err != nil || !in {
		t.Fatalf("LoginStatus() = %v, %v; want true, nil", in, err)
	}
	e.newSession(t)
}

func TestLogin_CodeCompletesTheLogin(t *testing.T) {
	e := newAuthEnv(t, false)
	s := e.ctrl.Sessions()
	if err := s.StartLogin(); err != nil {
		t.Fatalf("StartLogin() = %v", err)
	}
	e.waitLogin(t, "waiting")
	got := e.emit.waitFor(t, "login URL", func(ev event) bool {
		c, ok := ev.data.(desktop.LoginChanged)
		return ok && c.URL != ""
	}).data.(desktop.LoginChanged)
	if got.URL != "https://claude.com/cai/oauth/authorize?state=test-only" {
		t.Errorf("login URL = %q", got.URL)
	}
	if err := s.SubmitLoginCode("test-only-code"); err != nil {
		t.Fatalf("SubmitLoginCode() = %v", err)
	}
	e.waitLogin(t, "done")
	if raw, err := os.ReadFile(filepath.Join(e.authDir, "code")); err != nil || string(raw) != "test-only-code" {
		t.Errorf("code read by claude = %q, %v", raw, err)
	}
	e.newSession(t)
}

func TestLogin_StartTwiceRunsOneLogin(t *testing.T) {
	e := newAuthEnv(t, false)
	s := e.ctrl.Sessions()
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() {
			if err := s.StartLogin(); err != nil {
				t.Errorf("StartLogin() = %v", err)
			}
		})
	}
	wg.Wait()
	e.waitURL(t)
	if err := s.StartLogin(); err != nil {
		t.Fatalf("StartLogin() while a login runs = %v", err)
	}
	if err := s.SubmitLoginCode("test-only-code"); err != nil {
		t.Fatal(err)
	}
	e.waitLogin(t, "done")
	if n := e.logins(t); n != 1 {
		t.Errorf("claude auth login ran %d times, want 1", n)
	}
}

// The end of a login is never reported after a newer login started.
func TestLogin_EndOfAnOldLoginDoesNotHideANewOne(t *testing.T) {
	e := newAuthEnv(t, false)
	s := e.ctrl.Sessions()
	if err := os.WriteFile(filepath.Join(e.authDir, "slow-status"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := s.StartLogin(); err != nil {
		t.Fatal(err)
	}
	e.waitURL(t)
	if err := s.SubmitLoginCode("rejected"); err != nil {
		t.Fatal(err)
	}
	// Keep asking for a login until a second one runs.
	deadline := time.Now().Add(10 * time.Second)
	for e.logins(t) < 2 {
		if time.Now().After(deadline) {
			t.Fatal("no second login")
		}
		if err := s.StartLogin(); err != nil {
			t.Fatal(err)
		}
		time.Sleep(50 * time.Millisecond)
	}
	// Give the first login's status check time to end.
	time.Sleep(1500 * time.Millisecond)
	var last string
	for _, ev := range e.emit.events() {
		if c, ok := ev.data.(desktop.LoginChanged); ok {
			last = c.State
		}
	}
	if last != desktop.LoginWaiting {
		t.Fatalf("last login state = %q while a login runs, want waiting", last)
	}
}

func TestLogin_FailsWhenClaudeEndsWithoutLogin(t *testing.T) {
	e := newAuthEnv(t, false)
	s := e.ctrl.Sessions()
	if err := s.StartLogin(); err != nil {
		t.Fatal(err)
	}
	e.emit.waitFor(t, "login URL", func(ev event) bool {
		c, ok := ev.data.(desktop.LoginChanged)
		return ok && c.URL != ""
	})
	// The fake login ends without logging in when it reads this code.
	if err := s.SubmitLoginCode("rejected"); err != nil {
		t.Fatal(err)
	}
	e.waitLogin(t, "failed")
	if _, err := s.New(); !errors.Is(err, desktop.ErrLoginRequired) {
		t.Errorf("New() after a failed login = %v, want ErrLoginRequired", err)
	}
}

func TestLogin_CodeNeedsARunningLogin(t *testing.T) {
	e := newAuthEnv(t, false)
	if err := e.ctrl.Sessions().SubmitLoginCode("x"); !errors.Is(err, desktop.ErrLoginNotRunning) {
		t.Fatalf("SubmitLoginCode() = %v, want ErrLoginNotRunning", err)
	}
	if err := e.ctrl.Sessions().CancelLogin(); err != nil {
		t.Fatalf("CancelLogin() with no login = %v, want nil", err)
	}
}

func TestLogin_CloseEndsTheLogin(t *testing.T) {
	e := newAuthEnv(t, false)
	if err := e.ctrl.Sessions().StartLogin(); err != nil {
		t.Fatal(err)
	}
	e.waitLogin(t, "waiting")
	if err := e.ctrl.Close(closeCtx(t)); err != nil {
		t.Fatalf("Close() = %v", err)
	}
	if err := e.ctrl.Sessions().StartLogin(); !errors.Is(err, desktop.ErrClosed) {
		t.Errorf("StartLogin() after Close = %v, want ErrClosed", err)
	}
}
