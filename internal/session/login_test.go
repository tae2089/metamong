package session_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/doodlincorp/metamong/internal/session"
)

// fakeClaudeScript writes an executable shell script that stands in for claude.
func fakeClaudeScript(t *testing.T, body string) (claude, dir string) {
	t.Helper()
	dir = t.TempDir()
	claude = filepath.Join(dir, "claude")
	if err := os.WriteFile(claude, []byte("#!/bin/sh\n"+body), 0o700); err != nil {
		t.Fatal(err)
	}
	return claude, dir
}

func TestClaudeCode_LoggedIn_ReadsTheExitCode(t *testing.T) {
	for _, tc := range []struct {
		name    string
		exit    string
		want    bool
		wantErr bool
	}{
		{name: "logged in", exit: "0", want: true},
		{name: "logged out", exit: "1", want: false},
		{name: "broken", exit: "3", wantErr: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			claude, dir := fakeClaudeScript(t, `[ "$1 $2" = "auth status" ] || exit 9
echo '{"loggedIn":true,"email":"someone@example.invalid"}'
exit `+tc.exit+"\n")
			got, err := session.ClaudeCode{Path: claude}.LoggedIn(context.Background(), dir)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("LoggedIn() = %v, nil; want an error", got)
				}
				return
			}
			if err != nil || got != tc.want {
				t.Fatalf("LoggedIn() = %v, %v; want %v, nil", got, err, tc.want)
			}
		})
	}
}

// loginScript prints what "claude auth login" prints without a terminal, then
// saves the code it reads to code.txt.
func loginScript(url string) string {
	return `[ "$1 $2" = "auth login" ] || exit 9
echo 'Opening browser to sign in…'
printf 'If the browser did not open, visit: \033]8;;` + url + `\007` + url + `\033]8;;\007\n'
printf 'Paste code here if prompted > '
read code
printf '%s' "$code" > "$(dirname "$0")/code.txt"
`
}

type urls struct {
	mu   sync.Mutex
	seen []string
}

func (u *urls) add(s string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.seen = append(u.seen, s)
}

func (u *urls) get() []string {
	u.mu.Lock()
	defer u.mu.Unlock()
	return append([]string(nil), u.seen...)
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestClaudeCode_Login_ReportsTheURLOnceAndPassesTheCode(t *testing.T) {
	const url = "https://claude.com/cai/oauth/authorize?code=true&state=test-only"
	claude, dir := fakeClaudeScript(t, loginScript(url))
	var got urls
	login, err := session.ClaudeCode{Path: claude}.Login(context.Background(), dir, got.add)
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the login URL", func() bool { return len(got.get()) > 0 })
	if err := login.SubmitCode("test-only-code#state"); err != nil {
		t.Fatalf("SubmitCode() = %v", err)
	}
	if err := login.Wait(); err != nil {
		t.Fatalf("Wait() = %v", err)
	}
	if seen := got.get(); len(seen) != 1 || seen[0] != url {
		t.Fatalf("reported URLs = %q, want only %q", seen, url)
	}
	code, err := os.ReadFile(filepath.Join(dir, "code.txt"))
	if err != nil || string(code) != "test-only-code#state" {
		t.Fatalf("code read by claude = %q, %v", code, err)
	}
}

func TestClaudeCode_Login_IgnoresURLsOutsideAnthropic(t *testing.T) {
	for _, url := range []string{
		"https://claude.com.example.invalid/oauth",
		"http://claude.com/oauth",
		"https://example.invalid/claude.com",
		"https://claude.com@evil.invalid/oauth",
		"https://claude.com:8443/oauth",
	} {
		t.Run(url, func(t *testing.T) {
			claude, dir := fakeClaudeScript(t, loginScript(url))
			var got urls
			login, err := session.ClaudeCode{Path: claude}.Login(context.Background(), dir, got.add)
			if err != nil {
				t.Fatal(err)
			}
			if err := login.SubmitCode("x"); err != nil {
				t.Fatal(err)
			}
			if err := login.Wait(); err != nil {
				t.Fatal(err)
			}
			if seen := got.get(); len(seen) != 0 {
				t.Fatalf("reported URLs = %q, want none", seen)
			}
		})
	}
}

func TestClaudeCode_Login_AcceptsSubdomainsOfAnthropicHosts(t *testing.T) {
	const url = "https://platform.claude.com/oauth/authorize?x=1"
	claude, dir := fakeClaudeScript(t, loginScript(url))
	var got urls
	login, err := session.ClaudeCode{Path: claude}.Login(context.Background(), dir, got.add)
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the login URL", func() bool { return len(got.get()) > 0 })
	if err := login.SubmitCode("x"); err != nil {
		t.Fatalf("SubmitCode() = %v", err)
	}
	if err := login.Wait(); err != nil {
		t.Fatalf("Wait() = %v", err)
	}
	if seen := got.get(); len(seen) != 1 || seen[0] != url {
		t.Fatalf("reported URLs = %q, want %q", seen, url)
	}
}

func TestLogin_SubmitCodeRejectsInvalidCodes(t *testing.T) {
	claude, dir := fakeClaudeScript(t, loginScript("https://claude.com/x"))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	login, err := session.ClaudeCode{Path: claude}.Login(ctx, dir, func(string) {})
	if err != nil {
		t.Fatal(err)
	}
	for _, code := range []string{"", "a\nb", "a\rb", "코드", strings.Repeat("a", 513)} {
		if err := login.SubmitCode(code); !errors.Is(err, session.ErrInvalidLoginCode) {
			t.Errorf("SubmitCode(%q) = %v, want ErrInvalidLoginCode", code, err)
		}
	}
	cancel()
	_ = login.Wait()
	if _, err := os.Stat(filepath.Join(dir, "code.txt")); err == nil {
		t.Fatal("claude read a code after only invalid codes were submitted")
	}
}

func TestLogin_EndsAfterAnOverlongOutputLine(t *testing.T) {
	// One line longer than the line reader takes, then more output than a
	// pipe holds: the login must keep reading so Claude can exit.
	claude, dir := fakeClaudeScript(t, "head -c 100000 /dev/zero | tr '\\0' a\necho\n"+
		"head -c 300000 /dev/zero | tr '\\0' b\necho\n")
	login, err := session.ClaudeCode{Path: claude}.Login(context.Background(), dir, func(string) {})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- login.Wait() }()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Wait() = %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Wait() did not return after Claude printed an overlong line")
	}
}

func TestLogin_CancellingTheContextEndsTheLogin(t *testing.T) {
	claude, dir := fakeClaudeScript(t, "sleep 300 &\nwait\n")
	ctx, cancel := context.WithCancel(context.Background())
	login, err := session.ClaudeCode{Path: claude}.Login(ctx, dir, func(string) {})
	if err != nil {
		t.Fatal(err)
	}
	cancel()
	done := make(chan error, 1)
	go func() { done <- login.Wait() }()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("Wait() = nil after cancel, want an error")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Wait() did not return after cancel")
	}
}
