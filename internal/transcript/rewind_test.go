package transcript_test

import (
	"bytes"
	"strings"
	"testing"

	"github.com/doodlincorp/metamong/internal/transcript"
)

func TestCopyThroughFollowsSelectedAnswerAncestry(t *testing.T) {
	const source = `{"uuid":"u1","parentUuid":null,"type":"user","sessionId":"old","message":{"content":"start"}}
{"uuid":"discard","parentUuid":"u1","type":"assistant","sessionId":"old","message":{"content":[{"type":"text","text":"other branch"}]}}
{"uuid":"a1","parentUuid":"u1","type":"assistant","sessionId":"old","message":{"content":[{"type":"text","text":"keep answer"}]}}
{"uuid":"u2","parentUuid":"a1","type":"user","sessionId":"old","message":{"content":"later prompt"}}
`
	var out bytes.Buffer
	if err := transcript.CopyThrough(&out, strings.NewReader(source), "a1:0", "new"); err != nil {
		t.Fatal(err)
	}
	got := out.String()
	if strings.Count(got, `"sessionId":"new"`) != 2 || !strings.Contains(got, "keep answer") ||
		strings.Contains(got, "other branch") || strings.Contains(got, "later prompt") {
		t.Fatalf("unexpected checkpoint contents: %s", got)
	}
}

func TestCopyThroughRejectsAnUnfinishedToolCall(t *testing.T) {
	const source = `{"uuid":"u1","parentUuid":null,"type":"user","message":{"content":"start"}}
{"uuid":"tool","parentUuid":"u1","type":"assistant","message":{"content":[{"type":"tool_use","id":"tool-1","name":"Read"}]}}
{"uuid":"a1","parentUuid":"tool","type":"assistant","message":{"content":[{"type":"text","text":"answer"}]}}
`
	var out bytes.Buffer
	if err := transcript.CopyThrough(&out, strings.NewReader(source), "a1:0", "new"); err == nil || out.Len() != 0 {
		t.Fatal("copied a checkpoint whose tool call is missing its result")
	}
	const result = `{"uuid":"result","parentUuid":"tool","type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"tool-1","content":"result"}]}}` + "\n"
	complete := strings.Replace(source, `{"uuid":"a1","parentUuid":"tool"`, result+`{"uuid":"a1","parentUuid":"result"`, 1)
	if err := transcript.CopyThrough(&out, strings.NewReader(complete), "a1:0", "new"); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), `"type":"tool_result"`) {
		t.Fatal("the checkpoint is missing the tool result")
	}
}

func TestCopyThroughEndsAtSelectedBlock(t *testing.T) {
	const input = `{"uuid":"a1","type":"assistant","message":{"content":[{"type":"text","text":"selected"},{"type":"text","text":"later block"}]}}` + "\n"
	var out bytes.Buffer
	if err := transcript.CopyThrough(&out, strings.NewReader(input), "a1:0", "new"); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "selected") || strings.Contains(out.String(), "later block") {
		t.Fatal("copied text after the selected block")
	}
}
