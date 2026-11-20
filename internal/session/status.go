package session

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
)

// Status is the agent state shown to the user (spec §4.4). It comes from
// Claude Code hooks, so it is advisory: managed settings can block hooks.
type Status string

// Agent states.
const (
	StatusWorking Status = "working"
	StatusBlocked Status = "blocked"
	StatusDone    Status = "done"
	StatusExited  Status = "exited"
)

// StatusSink receives agent status changes. Calls are serialized, and each
// one is made only when the status changes. AgentStatus must not call back
// into the Session.
type StatusSink interface {
	AgentStatus(sessionID string, st Status)
}

type permissionModeSink interface {
	AgentPermissionMode(sessionID, mode string)
}

type submittedPromptSink interface {
	AgentSubmittedPrompt(sessionID, text, promptID string)
	AgentCompletedPrompt(sessionID, promptID string, failed bool)
}

const (
	hookPathPrefix     = "/hooks/"
	hookTimeoutSeconds = 5
)

// hookEvents maps each Claude Code hook event Metamong listens to onto the
// status it means (spec §4.4). An empty status only updates transcript metadata.
// hookSettings also adds two PreToolUse groups that are not in this map: the
// AskUserQuestion and Bash matchers post to the "AskUserQuestion" and
// "PreBash" paths, which ServeHTTP handles before the status lookup.
var hookEvents = map[string]Status{
	"SessionEnd":         "",
	"SessionStart":       "",
	"UserPromptSubmit":   StatusWorking,
	"PostToolUse":        StatusWorking,
	"PostToolUseFailure": StatusWorking,
	"PermissionRequest":  StatusBlocked,
	"PreToolUse":         StatusBlocked,
	"Stop":               StatusDone,
	"StopFailure":        StatusDone,
	"idle_prompt":        StatusDone,
}

// hookSettings returns the --settings JSON that sends every event in
// hookEvents to baseURL+"/hooks/<event>". Like the MCP config, it holds
// only a reference to TokenEnv, never the token value. It also carries the
// fast mode choice and the user's .mcp.json server decisions from cfg
// (spec §4.2.2).
func hookSettings(baseURL string, cfg Config, statusline string) ([]byte, error) {
	// The keys follow Claude Code's settings format, not this repo's JSON
	// style.
	type hook struct {
		Type           string            `json:"type"`
		URL            string            `json:"url"`
		Headers        map[string]string `json:"headers"`
		AllowedEnvVars []string          `json:"allowedEnvVars"` //nolint:tagliatelle // Claude Code key
		Timeout        int               `json:"timeout"`
	}
	type group struct {
		Matcher string `json:"matcher,omitempty"`
		Hooks   []hook `json:"hooks"`
	}
	hooks := make(map[string][]group, len(hookEvents))
	for event := range hookEvents {
		g := group{Hooks: []hook{{
			Type:           "http",
			URL:            baseURL + hookPathPrefix + event,
			Headers:        map[string]string{"Authorization": "Bearer $" + TokenEnv},
			AllowedEnvVars: []string{TokenEnv},
			Timeout:        hookTimeoutSeconds,
		}}}
		switch event {
		case "SessionStart", "SessionEnd":
			g.Matcher = "clear"
		case "PermissionRequest":
			g.Hooks[0].Timeout = permissionHookTimeoutSeconds
		case "PreToolUse":
			g.Matcher = requestInputTool
		}
		// Claude Code reports idle_prompt as a Notification with that matcher.
		claudeEvent := event
		if event == "idle_prompt" {
			g.Matcher = event
			claudeEvent = "Notification"
		}
		hooks[claudeEvent] = []group{g}
		if event == "PreToolUse" {
			question := g.Hooks[0]
			question.URL = baseURL + hookPathPrefix + "AskUserQuestion"
			question.Timeout = permissionHookTimeoutSeconds
			beforeBash := g.Hooks[0]
			beforeBash.URL = baseURL + hookPathPrefix + "PreBash"
			hooks[event] = append(hooks[event],
				group{Matcher: "AskUserQuestion", Hooks: []hook{question}},
				group{Matcher: "Bash", Hooks: []hook{beforeBash}})
		}
	}
	settings := map[string]any{"hooks": hooks}
	if cfg.FastMode != nil {
		settings["fastMode"] = *cfg.FastMode
	}
	if len(cfg.EnabledMCPServers) > 0 {
		settings["enabledMcpjsonServers"] = cfg.EnabledMCPServers
	}
	if len(cfg.DisabledMCPServers) > 0 {
		settings["disabledMcpjsonServers"] = cfg.DisabledMCPServers
	}
	if statusline != "" {
		settings["statusLine"] = map[string]string{"type": "command", "command": statusline}
	}
	b, err := json.Marshal(settings)
	if err != nil {
		return nil, fmt.Errorf("encode hook settings: %w", err)
	}
	return b, nil
}

// statusReporter passes status changes to a StatusSink and transcript paths
// to a transcriptReporter. Once it reported StatusExited, it reports
// nothing more of either (spec §4.4).
type statusReporter struct {
	sessionID string
	sink      StatusSink
	// transcript takes transcript_path from hook bodies. Nil means the
	// body is not read.
	transcript  *transcriptReporter
	permissions *permissions
	bash        bashChanges

	mu       sync.Mutex // guards status and prompt identity, and serializes status sink calls
	last     Status
	promptID string
}

func (r *statusReporter) report(st Status, event, promptID string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if event == "UserPromptSubmit" {
		r.promptID = promptID
	}
	if (event == "Stop" || event == "StopFailure") && promptID != "" && r.promptID != "" && promptID != r.promptID {
		return
	}
	if r.last == st || r.last == StatusExited {
		return
	}
	if (event == "PostToolUse" || event == "PostToolUseFailure") && r.last != StatusBlocked {
		return
	}
	r.last = st
	if st == StatusExited && r.transcript != nil {
		r.transcript.stop()
	}
	r.sink.AgentStatus(r.sessionID, st)
}

// ServeHTTP handles one hook request. The event comes only from the path.
// It reads the transcript path and the details of supported permission requests.
// A bad body still reports the status.
func (r *statusReporter) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if req.URL.Path == usagePath {
		r.reportUsage(w, req)
		return
	}
	event := strings.TrimPrefix(req.URL.Path, hookPathPrefix)
	st, ok := hookEvents[event]
	if event == "AskUserQuestion" {
		st, ok = StatusBlocked, true
	}
	if event == "PreBash" {
		r.reportBashChanges(event, readHookBody(w, req.Body))
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if !ok {
		http.NotFound(w, req)
		return
	}
	body := r.readStatusBody(w, req, event)
	r.reportBashChanges(event, body)
	if event == "SessionEnd" {
		if r.transcript != nil {
			r.transcript.clearFromBody(body)
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if event == "SessionStart" && !isClearStart(body) {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	r.reportTranscript(body)
	r.reportPermissionMode(body)
	prompt := readPromptEvent(event, body)
	if st != "" {
		r.report(st, event, prompt.ID)
	}
	r.reportPromptEvent(event, prompt)
	if event == "AskUserQuestion" {
		r.offerQuestion(w, req, body)
		return
	}
	if event == "PermissionRequest" {
		if tool, details := permissionDetails(body); strings.TrimSpace(details) != "" {
			r.permissions.handle(req.Context(), w, tool, details)
			return
		}
	}
	// An empty 2xx body means "no decision" to Claude Code.
	w.WriteHeader(http.StatusNoContent)
}

func (r *statusReporter) readStatusBody(w http.ResponseWriter, req *http.Request, event string) []byte {
	if r.transcript != nil || event == "PermissionRequest" || event == "AskUserQuestion" {
		return readHookBody(w, req.Body)
	}
	return nil
}

func (r *statusReporter) reportTranscript(body []byte) {
	if r.transcript != nil && body != nil {
		r.transcript.fromBody(body)
	}
}

func isClearStart(body []byte) bool {
	var hook struct {
		Source string `json:"source"`
	}
	return json.Unmarshal(body, &hook) == nil && hook.Source == "clear"
}

type promptEvent struct {
	Prompt string `json:"prompt"`
	ID     string `json:"prompt_id"`
}

func readPromptEvent(event string, body []byte) promptEvent {
	if event != "UserPromptSubmit" && event != "Stop" && event != "StopFailure" {
		return promptEvent{}
	}
	var hook promptEvent
	if json.Unmarshal(body, &hook) != nil {
		return promptEvent{}
	}
	return hook
}

func (r *statusReporter) reportPromptEvent(event string, hook promptEvent) {
	sink, ok := r.sink.(submittedPromptSink)
	if !ok {
		return
	}
	if event == "UserPromptSubmit" && hook.Prompt != "" {
		sink.AgentSubmittedPrompt(r.sessionID, hook.Prompt, hook.ID)
	}
	if event != "UserPromptSubmit" && hook.ID != "" {
		sink.AgentCompletedPrompt(r.sessionID, hook.ID, event == "StopFailure")
	}
}

func (r *statusReporter) reportPermissionMode(body []byte) {
	sink, ok := r.sink.(permissionModeSink)
	if !ok || len(body) == 0 {
		return
	}
	var hook struct {
		Mode string `json:"permission_mode"`
	}
	if json.Unmarshal(body, &hook) != nil {
		return
	}
	switch hook.Mode {
	case "default", "manual", "plan", "acceptEdits", "auto", "dontAsk", "bypassPermissions":
		sink.AgentPermissionMode(r.sessionID, hook.Mode)
	}
}
