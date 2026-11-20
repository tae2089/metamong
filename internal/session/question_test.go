package session

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestQuestionReturnsOnlyOfferedChoicesToPreToolUse(t *testing.T) {
	changed := make(chan struct{}, 2)
	p := newPermissions(func() { changed <- struct{}{} })
	if err := p.setChat(true); err != nil {
		t.Fatal(err)
	}
	reporter := statusReporter{permissions: p}
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/hooks/AskUserQuestion", nil)
	out := httptest.NewRecorder()
	body := []byte(`{"tool_name":"AskUserQuestion","tool_input":{"questions":[{"question":"Color?","header":"Color","options":[{"label":"Blue"},{"label":"Red"}],"multiSelect":false}]}}`)
	go reporter.offerQuestion(out, req, body)
	select {
	case <-changed:
	case <-time.After(time.Second):
		t.Fatal("question never reached the chat list")
	}
	requests := p.list()
	if len(requests) != 1 {
		t.Fatalf("got %d pending requests", len(requests))
	}
	id := requests[0].ID
	if err := p.resolve(id, "allow"); err == nil {
		t.Fatal("generic approval answered a question")
	}
	if err := p.choose(id, "allow", map[string][]string{"Color?": {"Green"}}); err == nil {
		t.Fatal("unsupported answer was accepted")
	}
	if err := p.choose(id, "allow", map[string][]string{"Color?": {"Blue"}}); err != nil {
		t.Fatal(err)
	}
	var response struct {
		Output struct {
			Event string `json:"hookEventName"` //nolint:tagliatelle // Claude wire field
			Input struct {
				Answers   map[string]string `json:"answers"`
				Questions []struct {
					Header string `json:"header"`
				} `json:"questions"`
			} `json:"updatedInput"` //nolint:tagliatelle // Claude wire field
		} `json:"hookSpecificOutput"` //nolint:tagliatelle // Claude wire field
	}
	if err := json.Unmarshal(out.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.Output.Event != "PreToolUse" || response.Output.Input.Answers["Color?"] != "Blue" ||
		len(response.Output.Input.Questions) != 1 || response.Output.Input.Questions[0].Header != "Color" {
		t.Fatalf("unexpected question response: %+v", response)
	}
}
