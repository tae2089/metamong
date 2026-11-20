package desktop

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/doodlincorp/metamong/internal/session"
	"github.com/doodlincorp/metamong/internal/workdir"
)

// EventLoginChanged carries LoginChanged to the frontend.
const EventLoginChanged = "login:changed"

// Login states in LoginChanged (spec §4.2.1).
const (
	LoginWaiting   = "waiting"
	LoginDone      = "done"
	LoginFailed    = "failed"
	LoginCancelled = "cancelled"
)

// loginCheckTimeout bounds one "claude auth status" (spec §4.2.1).
const loginCheckTimeout = 15 * time.Second

var (
	// ErrLoginRequired means Claude Code has no login, so no session starts
	// until the user logs in (spec §4.2.1).
	ErrLoginRequired = errors.New("claude login required")
	// ErrLoginNotRunning means a login code came while no login runs.
	ErrLoginNotRunning = errors.New("no login running")
)

// LoginChanged is the login:changed payload. URL is the login page Claude
// printed while State is waiting, or empty.
type LoginChanged struct {
	State string `json:"state"`
	URL   string `json:"url"`
}

// loginLauncher is a launcher that can check and start the Claude login.
// Launchers without it never ask for a login.
type loginLauncher interface {
	LoggedIn(ctx context.Context, dir string) (bool, error)
	Login(ctx context.Context, dir string, onURL func(string)) (*session.Login, error)
}

// loginRun is the running login. proc is nil while it starts. Fields are
// guarded by Controller.mu.
type loginRun struct {
	proc      *session.Login
	cancel    context.CancelFunc
	cancelled bool
}

// loggedIn reports whether the agent has a login. It is true for launchers
// that cannot check. Cancelling ctx ends the check.
func (c *Controller) loggedIn(ctx context.Context) (bool, error) {
	launcher, ok := c.launcher.(loginLauncher)
	if !ok {
		return true, nil
	}
	if _, err := workdir.Prepare(c.dir); err != nil {
		return false, fmt.Errorf("prepare agent working directory: %w", err)
	}
	ctx, cancel := context.WithTimeout(ctx, loginCheckTimeout)
	defer cancel()
	return launcher.LoggedIn(ctx, c.dir)
}

// requireLogin returns ErrLoginRequired when the agent has no login.
func (c *Controller) requireLogin() error {
	in, err := c.loggedIn(context.Background())
	if err != nil {
		return err
	}
	if !in {
		return ErrLoginRequired
	}
	return nil
}

func (c *Controller) emitLogin(state, url string) {
	c.emit.Emit(EventLoginChanged, LoginChanged{State: state, URL: url})
}

// claimLogin makes run the running login and reports it. It returns false,
// with no event, when a login already runs.
func (c *Controller) claimLogin(run *loginRun) (bool, error) {
	c.loginEmitMu.Lock()
	defer c.loginEmitMu.Unlock()
	c.mu.Lock()
	switch {
	case c.closed:
		c.mu.Unlock()
		return false, ErrClosed
	case c.login != nil:
		c.mu.Unlock()
		return false, nil
	}
	c.login = run
	c.wg.Add(1)
	c.mu.Unlock()
	c.emitLogin(LoginWaiting, "")
	return true, nil
}

// startLogin starts "claude auth login" unless a login already runs.
func (c *Controller) startLogin() error {
	launcher, ok := c.launcher.(loginLauncher)
	if !ok {
		return nil
	}
	if _, err := workdir.Prepare(c.dir); err != nil {
		return fmt.Errorf("prepare agent working directory: %w", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	run := &loginRun{cancel: cancel}
	claimed, err := c.claimLogin(run)
	if !claimed {
		cancel()
		return err
	}
	proc, err := launcher.Login(ctx, c.dir, func(url string) { c.emitLogin(LoginWaiting, url) })
	if err != nil {
		cancelled := c.endLogin(run, LoginFailed)
		cancel()
		c.wg.Done()
		if cancelled {
			return nil
		}
		return err
	}
	c.mu.Lock()
	run.proc = proc
	c.mu.Unlock()
	go c.watchLogin(ctx, run)
	return nil
}

// watchLogin waits for the login to end and reports how it ended. The login
// stays the running one until it is reported, so a new login cannot start
// while its result is checked. ctx is the login's context, so a cancel also
// ends the check.
func (c *Controller) watchLogin(ctx context.Context, run *loginRun) {
	defer c.wg.Done()
	defer run.cancel()
	_ = run.proc.Wait() // The status check below decides the result.

	c.mu.Lock()
	cancelled := run.cancelled
	c.mu.Unlock()
	state := LoginCancelled
	if !cancelled {
		state = LoginFailed
		if in, err := c.loggedIn(ctx); err == nil && in {
			state = LoginDone
		} else if err != nil {
			slog.Warn("read Claude login status after login", "err", err)
		}
	}
	c.endLogin(run, state)
}

// endLogin forgets run if it is still the running login and reports state,
// or cancelled when the login was cancelled. It reports whether it was.
func (c *Controller) endLogin(run *loginRun, state string) bool {
	c.loginEmitMu.Lock()
	defer c.loginEmitMu.Unlock()
	c.mu.Lock()
	cancelled := run.cancelled
	if c.login == run {
		c.login = nil
	}
	c.mu.Unlock()
	if cancelled {
		state = LoginCancelled
	}
	c.emitLogin(state, "")
	return cancelled
}

func (c *Controller) submitLoginCode(code string) error {
	c.mu.Lock()
	run := c.login
	var proc *session.Login
	if run != nil {
		proc = run.proc
	}
	c.mu.Unlock()
	if proc == nil {
		return ErrLoginNotRunning
	}
	return proc.SubmitCode(code)
}

// cancelLogin kills the running login. It does nothing when none runs.
func (c *Controller) cancelLogin() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.login == nil {
		return
	}
	c.login.cancelled = true
	c.login.cancel()
}

// LoginStatus reports whether Claude Code has a login (spec §4.2.1).
func (s *SessionService) LoginStatus() (bool, error) {
	return s.c.loggedIn(context.Background())
}

// StartLogin starts the Claude login and reports it with login:changed. It
// does nothing while a login runs.
func (s *SessionService) StartLogin() error { return s.c.startLogin() }

// SubmitLoginCode passes the code the login page showed to the running login.
func (s *SessionService) SubmitLoginCode(code string) error { return s.c.submitLoginCode(code) }

// CancelLogin ends the running login. It does nothing when none runs.
func (s *SessionService) CancelLogin() error {
	s.c.cancelLogin()
	return nil
}
