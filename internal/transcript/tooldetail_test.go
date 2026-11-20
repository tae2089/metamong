package transcript

import (
	"slices"
	"strconv"
	"strings"
	"testing"
)

// finishedTool decodes a tool_use line and its result line and returns the
// finished tool message.
func finishedTool(t *testing.T, use, result string) Message {
	t.Helper()
	var d decoder
	for _, m := range slices.Backward(decodeAll(&d, use, result)) {
		if m.Kind == KindTool && m.Completed {
			return m
		}
	}
	t.Fatal("no finished tool message")
	return Message{}
}

func toolUse(name, input string) string {
	return `{"type":"assistant","uuid":"a1","timestamp":"2026-11-20T10:00:00.000Z","message":{"content":[{"type":"tool_use","id":"t1","name":"` + name + `","input":` + input + `}]}}`
}

func toolResult(result, content string, isError bool) string {
	errField := ""
	if isError {
		errField = `,"is_error":true`
	}
	return `{"type":"user","uuid":"u1","timestamp":"2026-11-20T10:00:01.500Z","toolUseResult":` + result + `,"message":{"content":[{"type":"tool_result","tool_use_id":"t1"` + errField + `,"content":` + content + `}]}}`
}

func TestBashToolShowsCommandOutputExitCodeAndDuration(t *testing.T) {
	t.Run("success", func(t *testing.T) {
		m := finishedTool(t, toolUse("Bash", `{"command":"ls -la","description":"list"}`),
			toolResult(`{"stdout":"a","stderr":"","interrupted":false}`, `"a\nb"`, false))
		if m.Detail != "ls -la" || m.Output != "a\nb" || m.ExitCode == nil || *m.ExitCode != 0 || m.DurationMS != 1500 {
			t.Fatalf("got detail=%q output=%q exit=%v duration=%d", m.Detail, m.Output, m.ExitCode, m.DurationMS)
		}
	})
	t.Run("failure with exit code", func(t *testing.T) {
		m := finishedTool(t, toolUse("Bash", `{"command":"false"}`),
			toolResult(`"Error: Exit code 2\nboom"`, `"Exit code 2\nboom"`, true))
		if m.ExitCode == nil || *m.ExitCode != 2 || m.Output != "boom" {
			t.Fatalf("exit=%v output=%q", m.ExitCode, m.Output)
		}
	})
	t.Run("failure without exit code", func(t *testing.T) {
		m := finishedTool(t, toolUse("Bash", `{"command":"x"}`),
			toolResult(`"Error: denied"`, `"Permission denied"`, true))
		if m.ExitCode != nil || m.Output != "Permission denied" {
			t.Fatalf("exit=%v output=%q", m.ExitCode, m.Output)
		}
	})
	t.Run("interrupted", func(t *testing.T) {
		m := finishedTool(t, toolUse("Bash", `{"command":"sleep 9"}`),
			toolResult(`{"stdout":"","stderr":"","interrupted":true}`, `"[Request interrupted by user]"`, true))
		if m.ExitCode != nil {
			t.Fatalf("exit = %d, want none", *m.ExitCode)
		}
	})
	t.Run("bad timestamps leave no duration", func(t *testing.T) {
		use := strings.Replace(toolUse("Bash", `{"command":"a"}`), "2026-11-20T10:00:00.000Z", "soon", 1)
		m := finishedTool(t, use, toolResult(`{}`, `"a"`, false))
		if m.DurationMS != 0 {
			t.Fatalf("duration = %d, want none", m.DurationMS)
		}
	})
}

func TestToolResultOfMultiBlockLineIsNotAttributed(t *testing.T) {
	var d decoder
	use := `{"type":"assistant","uuid":"a1","message":{"content":[` +
		`{"type":"tool_use","id":"t1","name":"Edit","input":{"file_path":"/w/x.go"}},` +
		`{"type":"tool_use","id":"t2","name":"Write","input":{"file_path":"/w/y.go"}}]}}`
	result := `{"type":"user","uuid":"u1","toolUseResult":{"type":"create","filePath":"/w/y.go","content":"a\n","structuredPatch":[]},` +
		`"message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"},{"type":"tool_result","tool_use_id":"t2","content":"ok"}]}}`
	for _, m := range decodeAll(&d, use, result) {
		if m.Completed && (m.Change != nil || m.Edit != nil) {
			t.Fatalf("%s took the line's toolUseResult: change=%+v edit=%+v", m.ToolName, m.Change, m.Edit)
		}
	}
}

func TestToolDetailLimits(t *testing.T) {
	m := finishedTool(t, toolUse("Bash", `{"command":"`+strings.Repeat("c", 600)+`"}`), toolResult(`{}`, `"a"`, false))
	if len(m.Detail) > maxDetailBytes {
		t.Fatalf("detail is %d bytes", len(m.Detail))
	}

	var content []string
	for i := range 25 {
		content = append(content, `{"title":"`+strings.Repeat("t", 300)+`","url":"http://e.com/`+strconv.Itoa(i)+`"}`)
	}
	content = append([]string{`{"title":"long","url":"https://e.com/` + strings.Repeat("p", 2100) + `"}`}, content...)
	m = finishedTool(t, toolUse("WebSearch", `{"query":"q"}`),
		toolResult(`{"results":[{"content":[`+strings.Join(content, ",")+`]}]}`, `"done"`, false))
	if len(m.Links) != maxLinks || m.Links[0].URL != "http://e.com/0" || len(m.Links[0].Title) > maxLinkTitleBytes {
		t.Fatalf("got %d links, first %q title %d bytes", len(m.Links), m.Links[0].URL, len(m.Links[0].Title))
	}
}

func TestToolOutputIsBoundedAndSkippedForFileContent(t *testing.T) {
	m := finishedTool(t, toolUse("Grep", `{"pattern":"x"}`),
		toolResult(`{}`, `[{"type":"text","text":"`+strings.Repeat("y", 5000)+`"}]`, false))
	if m.Detail != "x" || len(m.Output) > 4096 || !strings.HasSuffix(m.Output, "…") {
		t.Fatalf("grep detail=%q output %d bytes", m.Detail, len(m.Output))
	}
	if m.ExitCode != nil {
		t.Fatal("non-Bash tool has an exit code")
	}

	m = finishedTool(t, toolUse("Read", `{"file_path":"/w/a.go"}`), toolResult(`{}`, `"package a"`, false))
	if m.Detail != "/w/a.go" || m.Output != "" {
		t.Fatalf("read detail=%q output=%q", m.Detail, m.Output)
	}
}

func TestWebSearchKeepsOnlyWebLinks(t *testing.T) {
	m := finishedTool(t, toolUse("WebSearch", `{"query":"go"}`),
		toolResult(`{"query":"go","results":[{"tool_use_id":"s1","content":[{"title":"Go","url":"https://go.dev"},{"title":"bad","url":"javascript:alert(1)"}]},"summary text"]}`, `"done"`, false))
	want := []SearchLink{{Title: "Go", URL: "https://go.dev"}}
	if !slices.Equal(m.Links, want) || m.Detail != "go" {
		t.Fatalf("links = %+v detail=%q", m.Links, m.Detail)
	}
}

func TestEditsCountChangedLines(t *testing.T) {
	m := finishedTool(t, toolUse("Edit", `{"file_path":"/w/x.go","old_string":"b","new_string":"c\nd"}`),
		toolResult(`{"filePath":"/w/x.go","structuredPatch":[{"lines":[" a","-b","+c","+d"]}]}`, `"ok"`, false))
	if m.Change == nil || *m.Change != (FileChange{File: "x.go", Added: 2, Removed: 1}) || m.Output != "" {
		t.Fatalf("edit change = %+v output=%q", m.Change, m.Output)
	}

	m = finishedTool(t, toolUse("Write", `{"file_path":"/w/n.txt","content":"a\nb\nc\n"}`),
		toolResult(`{"type":"create","filePath":"/w/n.txt","content":"a\nb\nc\n","structuredPatch":[]}`, `"ok"`, false))
	if m.Change == nil || *m.Change != (FileChange{File: "n.txt", Added: 3}) {
		t.Fatalf("write change = %+v", m.Change)
	}

	m = finishedTool(t, toolUse("Edit", `{"file_path":"/w/x.go","old_string":"b","new_string":"c"}`),
		toolResult(`"Error: no match"`, `"no match"`, true))
	if m.Change != nil {
		t.Fatalf("failed edit change = %+v", m.Change)
	}
}
