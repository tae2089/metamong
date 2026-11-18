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

const (
	hookPathPrefix     = "/hooks/"
	hookTimeoutSeconds = 5
)

// hookEvents maps each Claude Code hook event Metamong listens to onto the
// status it means (spec §4.4).
var hookEvents = map[string]Status{
	"UserPromptSubmit":   StatusWorking,
	"PostToolUse":        StatusWorking,
	"PostToolUseFailure": StatusWorking,
	"PermissionRequest":  StatusBlocked,
	"PreToolUse":         StatusBlocked,
	"Stop":               StatusDone,
	"StopFailure":        StatusDone,
}

// hookSettings returns the --settings JSON that sends every event in
// hookEvents to baseURL+"/hooks/<event>". Like the MCP config, it holds
// only a reference to TokenEnv, never the token value.
func hookSettings(baseURL string) ([]byte, error) {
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
		if event == "PreToolUse" {
			g.Matcher = requestInputTool
		}
		hooks[event] = []group{g}
	}
	b, err := json.Marshal(map[string]any{"hooks": hooks})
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
	transcript *transcriptReporter

	mu   sync.Mutex // guards last and serializes sink calls
	last Status
}

func (r *statusReporter) report(st Status) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.last == st || r.last == StatusExited {
		return
	}
	r.last = st
	if st == StatusExited && r.transcript != nil {
		r.transcript.stop()
	}
	r.sink.AgentStatus(r.sessionID, st)
}

// ServeHTTP handles one hook request. The event comes only from the path.
// From the body it takes only transcript_path (spec §4.4); a bad body still
// reports the status.
func (r *statusReporter) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	st, ok := hookEvents[strings.TrimPrefix(req.URL.Path, hookPathPrefix)]
	if !ok {
		http.NotFound(w, req)
		return
	}
	if r.transcript != nil {
		r.transcript.fromBody(w, req.Body)
	}
	r.report(st)
	// An empty 2xx body means "no decision" to Claude Code.
	w.WriteHeader(http.StatusNoContent)
}
