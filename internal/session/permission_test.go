package session

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestPermissionDetailsIncludesCompleteFileEdit(t *testing.T) {
	tool, details := permissionDetails([]byte(`{"tool_name":"Edit","tool_input":{"file_path":"/tmp/example","old_string":"before","new_string":"after"}}`))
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
	go p.handle(ctx, response, "Bash", "printf test")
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
	if err := p.resolve(requests[0].ID, "allow"); err == nil {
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
		go p.handle(t.Context(), response, "Bash", command)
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
			if err := p.resolve(request.ID, "allow"); err != nil {
				t.Fatal(err)
			}
			if err := p.resolve(request.ID, "deny"); err == nil {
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
		if tool, details := permissionDetails([]byte(body)); tool != "" || details != "" {
			t.Errorf("%s: shown in chat (%q, %d bytes), want Claude's own prompt", name, tool, len(details))
		}
	}
}
