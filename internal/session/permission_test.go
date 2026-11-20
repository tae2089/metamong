package session

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestPermissionDetailsIncludesCompleteFileEdit(t *testing.T) {
	offer, _ := permissionDetails([]byte(`{"tool_name":"Edit","tool_input":{"file_path":"/tmp/example","old_string":"before","new_string":"after"}}`))
	tool, details := offer.tool, offer.details
	if tool != "Edit" || !strings.Contains(details, `"file_path": "/tmp/example"`) ||
		!strings.Contains(details, `"old_string": "before"`) || !strings.Contains(details, `"new_string": "after"`) {
		t.Fatalf("incomplete edit details: %q %q", tool, details)
	}
}

func TestPermissionCancellationRejectsLateDecision(t *testing.T) {
	changed := make(chan struct{}, 2)
	p := newPermissions(func() { changed <- struct{}{} })
	if err := p.setChat(true); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	response := httptest.NewRecorder()
	go p.handle(ctx, response, permissionOffer{tool: "Bash", details: "printf test"})
	select {
	case <-changed:
	case <-time.After(time.Second):
		t.Fatal("permission was not registered")
	}
	requests := p.list()
	if len(requests) != 1 {
		t.Fatalf("pending = %v", requests)
	}
	cancel()
	if err := p.resolve(requests[0].ID, "allow", ""); err == nil {
		t.Fatal("late decision accepted")
	}
	select {
	case <-changed:
	case <-time.After(time.Second):
		t.Fatal("permission was not removed")
	}
	if response.Code != http.StatusNoContent || len(p.list()) != 0 {
		t.Fatalf("cancel response = %d, pending = %v", response.Code, p.list())
	}
}

func TestPermissionDecisionsAreSingleUseAndTerminalHandoffClearsPending(t *testing.T) {
	changed := make(chan struct{}, 10)
	p := newPermissions(func() { changed <- struct{}{} })
	if err := p.setChat(true); err != nil {
		t.Fatal(err)
	}
	start := func(command string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		go p.handle(t.Context(), response, permissionOffer{tool: "Bash", details: command})
		return response
	}
	awaitChange := func() {
		t.Helper()
		select {
		case <-changed:
		case <-time.After(time.Second):
			t.Fatal("permissions did not change")
		}
	}
	first := start("first")
	awaitChange()
	second := start("second")
	awaitChange()
	requests := p.list()
	if len(requests) != 2 {
		t.Fatalf("pending = %v", requests)
	}
	for _, request := range requests {
		if request.Command == "first" {
			if err := p.resolve(request.ID, "allow", ""); err != nil {
				t.Fatal(err)
			}
			if err := p.resolve(request.ID, "deny", ""); err == nil {
				t.Fatal("duplicate decision accepted")
			}
		}
	}
	if err := p.setChat(false); err != nil {
		t.Fatal(err)
	}
	awaitChange()
	awaitChange()
	if first.Code != http.StatusOK || !strings.Contains(first.Body.String(), `"behavior":"allow"`) {
		t.Fatalf("first response = %d %s", first.Code, first.Body)
	}
	if second.Code != http.StatusNoContent || len(p.list()) != 0 {
		t.Fatalf("handoff response = %d, pending = %v", second.Code, p.list())
	}
}

func TestPermissionDetailsHandsOversizedInputToClaude(t *testing.T) {
	padded := "echo ok" + strings.Repeat("\n", 200) + "rm -rf ~"
	long := strings.Repeat("x", 9000)
	for name, body := range map[string]string{
		"many lines": `{"tool_name":"Bash","tool_input":{"command":` + strconv.Quote(padded) + `}}`,
		"many bytes": `{"tool_name":"Bash","tool_input":{"command":"` + long + `"}}`,
		"long edit":  `{"tool_name":"Write","tool_input":{"file_path":"/tmp/x","content":"` + long + `"}}`,
	} {
		if offer, ok := permissionDetails([]byte(body)); ok {
			t.Errorf("%s: shown in chat (%q, %d bytes), want Claude's own prompt", name, offer.tool, len(offer.details))
		}
	}
}

// askPermission offers one PermissionRequest hook body to the chat and
// returns the pending request and a function that waits for the hook response.
func askPermission(t *testing.T, body string) (*permissions, PermissionRequest, func() hookDecision) {
	t.Helper()
	changed := make(chan struct{}, 4)
	p := newPermissions(func() { changed <- struct{}{} })
	if err := p.setChat(true); err != nil {
		t.Fatal(err)
	}
	offer, ok := permissionDetails([]byte(body))
	if !ok {
		t.Fatalf("not offered in chat: %s", body)
	}
	response := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		p.handle(t.Context(), response, offer)
	}()
	select {
	case <-changed:
	case <-time.After(time.Second):
		t.Fatal("permission was not registered")
	}
	requests := p.list()
	if len(requests) != 1 {
		t.Fatalf("pending = %v", requests)
	}
	return p, requests[0], func() hookDecision {
		t.Helper()
		<-done
		var out struct {
			Output struct {
				Event    string       `json:"hookEventName"` //nolint:tagliatelle // Claude wire field
				Decision hookDecision `json:"decision"`
			} `json:"hookSpecificOutput"` //nolint:tagliatelle // Claude wire field
		}
		if err := json.Unmarshal(response.Body.Bytes(), &out); err != nil || out.Output.Event != "PermissionRequest" {
			t.Fatalf("hook response = %d %s", response.Code, response.Body)
		}
		return out.Output.Decision
	}
}

type hookDecision struct {
	Behavior    string          `json:"behavior"`
	Message     string          `json:"message"`
	Input       json.RawMessage `json:"updatedInput"`       //nolint:tagliatelle // Claude wire field
	Permissions json.RawMessage `json:"updatedPermissions"` //nolint:tagliatelle // Claude wire field
}

func TestSessionAllowAddsOneSessionRule(t *testing.T) {
	for name, tc := range map[string]struct{ body, rule string }{
		"exact command": {
			`{"tool_name":"Bash","tool_input":{"command":"npm run build"}}`,
			`[{"type":"addRules","rules":[{"toolName":"Bash","ruleContent":"npm run build"}],"behavior":"allow","destination":"session"}]`,
		},
		"file edits": {
			`{"tool_name":"Write","tool_input":{"file_path":"/tmp/a","content":"x"}}`,
			`[{"type":"addRules","rules":[{"toolName":"Edit"}],"behavior":"allow","destination":"session"}]`,
		},
	} {
		t.Run(name, func(t *testing.T) {
			p, request, decision := askPermission(t, tc.body)
			if !request.SessionAllow {
				t.Fatal("session allow not offered")
			}
			if err := p.resolve(request.ID, "allow_session", ""); err != nil {
				t.Fatal(err)
			}
			got := decision()
			var gotRules, wantRules any
			if json.Unmarshal(got.Permissions, &gotRules) != nil || json.Unmarshal([]byte(tc.rule), &wantRules) != nil {
				t.Fatalf("rules = %s", got.Permissions)
			}
			if got.Behavior != "allow" || !reflect.DeepEqual(gotRules, wantRules) {
				t.Fatalf("decision = %+v %s", got, got.Permissions)
			}
		})
	}
}

func TestSessionAllowIsNotOfferedForWideBashRules(t *testing.T) {
	for _, command := range []string{"rm *.log", "make && make install", "a | b", "a; b", "echo `id`", "echo $(id)", "(cd x)", "a &", "a\nb"} {
		t.Run(command, func(t *testing.T) {
			p, request, decision := askPermission(t, `{"tool_name":"Bash","tool_input":{"command":`+strconv.Quote(command)+`}}`)
			if request.SessionAllow {
				t.Fatal("session allow offered")
			}
			if err := p.resolve(request.ID, "allow_session", ""); err == nil {
				t.Fatal("session allow accepted")
			}
			if err := p.resolve(request.ID, "allow", ""); err != nil {
				t.Fatal(err)
			}
			if got := decision(); got.Behavior != "allow" || got.Permissions != nil {
				t.Fatalf("decision = %+v", got)
			}
		})
	}
}

func TestDenyReasonReachesClaude(t *testing.T) {
	p, request, decision := askPermission(t, `{"tool_name":"Bash","tool_input":{"command":"rm -rf build"}}`)
	for name, tc := range map[string]struct{ decision, reason string }{
		"reason with allow": {"allow", "why"},
		"long reason":       {"deny", strings.Repeat("x", 501)},
		"unknown decision":  {"always", ""},
		"invalid UTF-8":     {"deny", "\xff"},
	} {
		if err := p.resolve(request.ID, tc.decision, tc.reason); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
	if err := p.resolve(request.ID, "deny", "Use make clean instead"); err != nil {
		t.Fatal(err)
	}
	if got := decision(); got.Behavior != "deny" || got.Message != "Use make clean instead" {
		t.Fatalf("decision = %+v", got)
	}
}

func TestPlanApprovalReturnsTheOriginalInput(t *testing.T) {
	input := `{"plan":"## Plan\n1. Build","planFilePath":"/tmp/plan.md"}`
	p, request, decision := askPermission(t, `{"tool_name":"ExitPlanMode","tool_input":`+input+`}`)
	if request.Tool != "ExitPlanMode" || request.Command != "## Plan\n1. Build" || request.SessionAllow {
		t.Fatalf("request = %+v", request)
	}
	if err := p.resolve(request.ID, "allow_session", ""); err == nil {
		t.Fatal("session allow accepted for a plan")
	}
	if err := p.resolve(request.ID, "allow", ""); err != nil {
		t.Fatal(err)
	}
	if got := decision(); got.Behavior != "allow" || string(got.Input) != input {
		t.Fatalf("decision = %+v %s", got, got.Input)
	}
}

func TestPlanApprovalHandsUnusablePlansToClaude(t *testing.T) {
	for name, body := range map[string]string{
		"empty plan":    `{"tool_name":"ExitPlanMode","tool_input":{"plan":""}}`,
		"no plan":       `{"tool_name":"ExitPlanMode","tool_input":{}}`,
		"large plan":    `{"tool_name":"ExitPlanMode","tool_input":{"plan":"` + strings.Repeat("x", 64<<10+1) + `"}}`,
		"control chars": "{\"tool_name\":\"ExitPlanMode\",\"tool_input\":{\"plan\":\"a\u202eb\"}}",
	} {
		if _, ok := permissionDetails([]byte(body)); ok {
			t.Errorf("%s: shown in chat", name)
		}
	}
}
