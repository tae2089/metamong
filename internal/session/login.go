package session

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"sync"
	"time"
)

// ErrInvalidLoginCode means a login code was empty, too long, or had a
// character other than printable ASCII without spaces.
var ErrInvalidLoginCode = errors.New("invalid login code")

// maxLoginCode is the longest login code SubmitCode accepts (spec §4.2.1).
const maxLoginCode = 512

// loginHosts are the hosts, and their subdomains, whose login URLs are shown
// to the user (spec §4.2.1).
var loginHosts = []string{"claude.com", "claude.ai", "anthropic.com"}

var urlCandidate = regexp.MustCompile("https://[^\\s\\x07\\x1b\"'<>]+")

// executable resolves the claude command.
func (c ClaudeCode) executable() (string, error) {
	name := c.Path
	if name == "" {
		name = "claude"
	}
	path, err := exec.LookPath(name)
	if err != nil {
		return "", fmt.Errorf("%w: %w", ErrAgentNotFound, err)
	}
	return path, nil
}

// LoggedIn reports whether Claude Code has a login. It reads only the exit
// code of "claude auth status": 0 is logged in and 1 is not. The output has
// account details and is discarded.
func (c ClaudeCode) LoggedIn(ctx context.Context, dir string) (bool, error) {
	path, err := c.executable()
	if err != nil {
		return false, err
	}
	err = claudeSubcommand(ctx, path, dir, "auth", "status").Run()
	if err == nil {
		return true, nil
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() == 1 && ctx.Err() == nil {
		return false, nil
	}
	return false, fmt.Errorf("read Claude login status: %w", err)
}

// Login is a running "claude auth login".
type Login struct {
	cmd  *exec.Cmd
	out  *os.File
	read chan struct{}

	mu    sync.Mutex
	stdin io.WriteCloser
}

// Login starts "claude auth login" without a terminal. Claude opens the
// browser and waits for the login to finish. onURL gets the first login URL
// on an Anthropic host that Claude prints; it runs on another goroutine.
// Cancelling ctx kills the login and the processes it started.
func (c ClaudeCode) Login(ctx context.Context, dir string, onURL func(string)) (*Login, error) {
	path, err := c.executable()
	if err != nil {
		return nil, err
	}
	cmd := claudeSubcommand(ctx, path, dir, "auth", "login")
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, fmt.Errorf("open Claude login input: %w", err)
	}
	out, w, err := os.Pipe()
	if err != nil {
		_ = stdin.Close()
		return nil, fmt.Errorf("open Claude login output: %w", err)
	}
	cmd.Stdout, cmd.Stderr = w, w
	if err := cmd.Start(); err != nil {
		_ = out.Close()
		_ = w.Close()
		return nil, fmt.Errorf("start Claude login: %w", err)
	}
	_ = w.Close()
	l := &Login{cmd: cmd, out: out, read: make(chan struct{}), stdin: stdin}
	go l.scan(onURL)
	return l, nil
}

// scan reports the first login URL. It ends when the output closes.
func (l *Login) scan(onURL func(string)) {
	defer close(l.read)
	reported := false
	sc := bufio.NewScanner(l.out)
	for sc.Scan() {
		if reported {
			continue
		}
		for _, candidate := range urlCandidate.FindAllString(sc.Text(), -1) {
			if loginURL(candidate) {
				reported = true
				onURL(candidate)
				break
			}
		}
	}
	// A line too long to scan stops the scanner. Keep reading, so Claude
	// never blocks on a full pipe.
	_, _ = io.Copy(io.Discard, l.out)
}

func loginURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	for _, allowed := range loginHosts {
		if host == allowed || strings.HasSuffix(host, "."+allowed) {
			return true
		}
	}
	return false
}

// SubmitCode writes a login code the browser showed to Claude's input. The
// code never appears in errors.
func (l *Login) SubmitCode(code string) error {
	if code == "" || len(code) > maxLoginCode {
		return ErrInvalidLoginCode
	}
	for i := range len(code) {
		if code[i] < 0x21 || code[i] > 0x7e {
			return ErrInvalidLoginCode
		}
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if _, err := io.WriteString(l.stdin, code+"\n"); err != nil {
		return fmt.Errorf("pass the login code to Claude: %w", err)
	}
	return nil
}

// Wait waits for the login to end. A process Claude left behind cannot keep
// it waiting for more than a second after Claude exits.
func (l *Login) Wait() error {
	err := l.cmd.Wait()
	select {
	case <-l.read:
	case <-time.After(time.Second):
	}
	_ = l.out.Close()
	<-l.read
	if err != nil {
		return fmt.Errorf("claude auth login: %w", err)
	}
	return nil
}
