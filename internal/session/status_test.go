package session_test

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/doodlincorp/metamong/internal/session"
)

type statusEvent struct {
	sessionID string
	status    session.Status
}

// statusSink records every status the session reports.
type statusSink struct {
	events chan statusEvent
}

func newStatusSink() *statusSink {
	return &statusSink{events: make(chan statusEvent, 32)}
}

func (s *statusSink) AgentStatus(sessionID string, st session.Status) {
	s.events <- statusEvent{sessionID: sessionID, status: st}
}

func (s *statusSink) next(t *testing.T) statusEvent {
	t.Helper()
	select {
	case e := <-s.events:
		return e
	case <-time.After(10 * time.Second):
		t.Fatal("no status reported")
		return statusEvent{}
	}
}

// none checks that nothing was reported. A hook request is answered after
// its status is reported, so no wait is needed once the request returned.
func (s *statusSink) none(t *testing.T) {
	t.Helper()
	select {
	case e := <-s.events:
		t.Errorf("unexpected status %q reported", e.status)
	default:
	}
}

// settingsHook and hookSettings follow Claude Code's settings format, not
// this repo's JSON style.
type settingsHook struct {
	Type           string            `json:"type"`
	URL            string            `json:"url"`
	Headers        map[string]string `json:"headers"`
	AllowedEnvVars []string          `json:"allowedEnvVars"` //nolint:tagliatelle // Claude Code key
	Timeout        int               `json:"timeout"`
}

type hookGroup struct {
	Matcher string         `json:"matcher"`
	Hooks   []settingsHook `json:"hooks"`
}

type hookSettings struct {
	Hooks map[string][]hookGroup `json:"hooks"`
}

func (e *sessionEnv) hookSettings(t *testing.T) hookSettings {
	t.Helper()
	raw, err := os.ReadFile(e.launcher.launched().SettingsPath)
	if err != nil {
		t.Fatalf("read hook settings: %v", err)
	}
	var s hookSettings
	if err := json.Unmarshal(raw, &s); err != nil {
		t.Fatalf("hook settings %s: %v", raw, err)
	}
	return s
}

// hookURL returns the URL the settings file gives Claude Code for event.
func (e *sessionEnv) hookURL(t *testing.T, event string) string {
	t.Helper()
	groups := e.hookSettings(t).Hooks[event]
	if event == "PreToolUse" && len(groups) == 3 {
		groups = groups[:1]
	}
	if len(groups) != 1 || len(groups[0].Hooks) != 1 {
		t.Fatalf("hook settings for %s = %+v, want one hook", event, groups)
	}
	return groups[0].Hooks[0].URL
}

// postHook sends a hook request like Claude Code does and returns the status
// code. token "" sends no Authorization header.
func postHook(t *testing.T, hookURL, token string) int {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, hookURL,
		strings.NewReader(`{"hook_event_name":"ignored","prompt":"private"}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST %s: %v", hookURL, err)
	}
	_ = resp.Body.Close()
	return resp.StatusCode
}

func (e *sessionEnv) hook(t *testing.T, event string) {
	t.Helper()
	if code := postHook(t, e.hookURL(t, event), e.launcher.launched().Token); code != http.StatusNoContent {
		t.Fatalf("hook %s status = %d, want 204", event, code)
	}
}

func TestSession_Start_WritesHookSettings(t *testing.T) {
	env := startSession(t, "echo")
	launched := env.launcher.launched()

	info, err := os.Stat(launched.SettingsPath)
	if err != nil {
		t.Fatalf("stat hook settings: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Errorf("hook settings mode = %o, want 600", perm)
	}
	raw, err := os.ReadFile(launched.SettingsPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), launched.Token) {
		t.Error("hook settings file contains the token value")
	}

	settings := env.hookSettings(t)
	var events []string
	for ev := range settings.Hooks {
		events = append(events, ev)
	}
	slices.Sort(events)
	wantEvents := []string{
		"Notification", "PermissionRequest", "PostToolUse", "PostToolUseFailure", "PreToolUse",
		"SessionEnd", "SessionStart", "Stop", "StopFailure", "UserPromptSubmit",
	}
	if !slices.Equal(events, wantEvents) {
		t.Errorf("hook events = %v, want %v", events, wantEvents)
	}
	for ev, groups := range settings.Hooks {
		if ev == "PreToolUse" && len(groups) == 3 {
			checkHookGroups(t, "AskUserQuestion", groups[1:2])
			checkHookGroups(t, "PreBash", groups[2:])
			groups = groups[:1]
		}
		checkHookGroups(t, ev, groups)
	}
}

// checkHookGroups checks the settings entry for one event (spec §4.2).
func checkHookGroups(t *testing.T, ev string, groups []hookGroup) {
	t.Helper()
	if len(groups) != 1 || len(groups[0].Hooks) != 1 {
		t.Errorf("%s hooks = %+v, want one hook", ev, groups)
		return
	}
	wantMatcher := map[string]string{"SessionStart": "clear", "SessionEnd": "clear", "PreToolUse": "mcp__metamong__request_input", "PreBash": "Bash"}[ev]
	wantPath := "/hooks/" + ev
	wantTimeout := 5
	switch ev {
	case "AskUserQuestion":
		wantMatcher = "AskUserQuestion"
		wantTimeout = 75
	case "PermissionRequest":
		wantTimeout = 75
	case "Notification":
		wantMatcher = "idle_prompt"
		wantPath = "/hooks/idle_prompt"
	}
	if groups[0].Matcher != wantMatcher {
		t.Errorf("%s matcher = %q, want %q", ev, groups[0].Matcher, wantMatcher)
	}
	h := groups[0].Hooks[0]
	u, err := url.Parse(h.URL)
	if err != nil {
		t.Errorf("%s url: %v", ev, err)
		return
	}
	if h.Type != "http" || u.Hostname() != "127.0.0.1" || u.Path != wantPath {
		t.Errorf("%s hook = %+v, want http hook to 127.0.0.1%s", ev, h, wantPath)
	}
	if h.Headers["Authorization"] != "Bearer $METAMONG_MCP_TOKEN" ||
		!slices.Equal(h.AllowedEnvVars, []string{"METAMONG_MCP_TOKEN"}) {
		t.Errorf("%s hook auth = %v %v, want token env reference", ev, h.Headers, h.AllowedEnvVars)
	}
	if h.Timeout != wantTimeout {
		t.Errorf("%s hook timeout = %d, want %d", ev, h.Timeout, wantTimeout)
	}
}

func TestSession_Hooks_ReportStatusOnChange(t *testing.T) {
	env := startSession(t, "echo")
	id := env.sess.ID()

	steps := []struct {
		event string
		want  session.Status // "" means no report
	}{
		{"PostToolUse", ""},
		{"PostToolUseFailure", ""},
		{"UserPromptSubmit", session.StatusWorking},
		{"PostToolUse", ""},
		{"PermissionRequest", session.StatusBlocked},
		{"PostToolUseFailure", session.StatusWorking},
		{"PreToolUse", session.StatusBlocked},
		{"PostToolUse", session.StatusWorking},
		{"Stop", session.StatusDone},
		{"PostToolUse", ""},
		{"PostToolUseFailure", ""},
		{"StopFailure", ""},
		{"UserPromptSubmit", session.StatusWorking},
		{"Notification", session.StatusDone},
		{"UserPromptSubmit", session.StatusWorking},
		{"StopFailure", session.StatusDone},
	}
	for _, st := range steps {
		env.hook(t, st.event)
		if st.want == "" {
			env.status.none(t)
			continue
		}
		got := env.status.next(t)
		if got.status != st.want || got.sessionID != id {
			t.Errorf("after %s: status = %+v, want %q for session %s", st.event, got, st.want, id)
		}
	}
}

func TestSession_Hooks_RejectBadRequests(t *testing.T) {
	env := startSession(t, "echo")
	stopURL := env.hookURL(t, "Stop")
	token := env.launcher.launched().Token

	if code := postHook(t, stopURL, ""); code != http.StatusUnauthorized {
		t.Errorf("hook without token status = %d, want 401", code)
	}
	if code := postHook(t, stopURL, "wrong"); code != http.StatusUnauthorized {
		t.Errorf("hook with wrong token status = %d, want 401", code)
	}
	unknown := strings.TrimSuffix(stopURL, "Stop") + "SessionUnknown"
	if code := postHook(t, unknown, token); code != http.StatusNotFound {
		t.Errorf("unknown hook event status = %d, want 404", code)
	}
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, stopURL, http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET %s: %v", stopURL, err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusMethodNotAllowed || resp.Header.Get("Allow") != http.MethodPost {
		t.Errorf("GET hook = %d Allow %q, want 405 Allow POST", resp.StatusCode, resp.Header.Get("Allow"))
	}
	env.status.none(t)
}

func TestSession_Status_ExitedEndsReports(t *testing.T) {
	env := startSession(t, "echo")
	env.output.waitFor(t, "agent ready")
	env.hook(t, "UserPromptSubmit")
	if got := env.status.next(t); got.status != session.StatusWorking {
		t.Fatalf("status = %q, want working", got.status)
	}

	if err := env.sess.Write([]byte("exit\n")); err != nil {
		t.Fatal(err)
	}
	waitExited(t, env.sess)
	if got := env.status.next(t); got.status != session.StatusExited {
		t.Fatalf("status after agent exit = %q, want exited", got.status)
	}

	env.hook(t, "Stop")
	env.status.none(t)
}

func TestSession_Close_ReportsExitedAndRemovesHookSettings(t *testing.T) {
	env := startSession(t, "echo")
	env.output.waitFor(t, "agent ready")
	settingsPath := env.launcher.launched().SettingsPath
	stopURL := env.hookURL(t, "Stop")

	if err := env.sess.Close(closeCtx(t)); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
	if got := env.status.next(t); got.status != session.StatusExited {
		t.Errorf("status after Close = %q, want exited", got.status)
	}
	if _, err := os.Stat(settingsPath); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("hook settings after Close: stat error = %v, want not exist", err)
	}
	if resp, err := postWithoutToken(t, stopURL); err == nil {
		_ = resp.Body.Close()
		t.Error("hook path still accepts connections after Close")
	}
}

func TestSession_Start_PassesMCPServerDecisions(t *testing.T) {
	env := startSession(t, "echo", func(c *session.Config) {
		c.EnabledMCPServers = []string{"alpha"}
		c.DisabledMCPServers = []string{"beta", "gamma"}
	})
	raw, err := os.ReadFile(env.launcher.launched().SettingsPath)
	if err != nil {
		t.Fatal(err)
	}
	var settings struct {
		Enabled  []string `json:"enabledMcpjsonServers"`  //nolint:tagliatelle // Claude Code key
		Disabled []string `json:"disabledMcpjsonServers"` //nolint:tagliatelle // Claude Code key
	}
	if err := json.Unmarshal(raw, &settings); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(settings.Enabled, []string{"alpha"}) || !slices.Equal(settings.Disabled, []string{"beta", "gamma"}) {
		t.Fatalf("settings MCP decisions = %+v, want alpha enabled, beta and gamma disabled", settings)
	}
}

func TestSession_Start_LeavesOutEmptyMCPServerDecisions(t *testing.T) {
	env := startSession(t, "echo")
	raw, err := os.ReadFile(env.launcher.launched().SettingsPath)
	if err != nil {
		t.Fatal(err)
	}
	var settings map[string]json.RawMessage
	if err := json.Unmarshal(raw, &settings); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"enabledMcpjsonServers", "disabledMcpjsonServers"} {
		if _, ok := settings[key]; ok {
			t.Errorf("settings has %s without decisions", key)
		}
	}
}

func TestSession_Start_AlwaysRegistersUsageStatusLine(t *testing.T) {
	env := startSession(t, "echo")
	raw, err := os.ReadFile(env.launcher.launched().SettingsPath)
	if err != nil {
		t.Fatal(err)
	}
	var settings struct {
		StatusLine struct {
			Type    string `json:"type"`
			Command string `json:"command"`
		} `json:"statusLine"` //nolint:tagliatelle // Claude Code key
	}
	if err := json.Unmarshal(raw, &settings); err != nil {
		t.Fatal(err)
	}
	if settings.StatusLine.Type != "command" ||
		!strings.Contains(settings.StatusLine.Command, " --metamong-statusline ") {
		t.Fatalf("statusLine = %+v, want the Metamong usage status line", settings.StatusLine)
	}
}
