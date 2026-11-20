package transcript

import (
	"encoding/json"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Tool detail limits (spec §4.6).
const (
	maxDetailBytes    = 500
	maxOutputBytes    = 4 << 10
	maxLinks          = 20
	maxLinkTitleBytes = 200
)

// SearchLink is one web search result link (spec §4.6).
type SearchLink struct {
	Title string `json:"title"`
	URL   string `json:"url"`
}

// FileChange counts the lines one successful edit changed (spec §4.6).
type FileChange struct {
	File    string `json:"file"`
	Added   int    `json:"added"`
	Removed int    `json:"removed"`
}

// detailKeys are the input fields that say what a tool ran on, in order.
var detailKeys = []string{"command", "file_path", "notebook_path", "path", "pattern", "query", "url"}

// toolDetail returns the first input field that says what a tool ran on.
func toolDetail(fields map[string]json.RawMessage) string {
	for _, key := range detailKeys {
		var s string
		if json.Unmarshal(fields[key], &s) == nil && s != "" {
			return shorten(s, maxDetailBytes)
		}
	}
	return ""
}

// noOutputTools are tools whose result body is file content, a subagent
// report or the task list, which the tool message does not carry.
var noOutputTools = map[string]bool{
	"Read": true, "Edit": true, "Write": true, "MultiEdit": true, "NotebookEdit": true,
	"Agent": true, "Task": true, "TodoWrite": true, "TaskCreate": true, "TaskUpdate": true,
}

var exitCodeLine = regexp.MustCompile(`^Exit code (-?[0-9]{1,5})(?:\n|$)`)

// finishTool adds what the tool result tells about a finished tool message.
// result is the line's toolUseResult, which belongs to b only when the line
// has a single block.
func (d *decoder) finishTool(m *Message, b block, result json.RawMessage, at time.Time) {
	if start, ok := d.toolStarts[b.ToolUseID]; ok {
		delete(d.toolStarts, b.ToolUseID)
		if !start.IsZero() && !at.IsZero() && !at.Before(start) {
			m.DurationMS = int(at.Sub(start).Milliseconds())
		}
	}
	text := resultText(b.Content)
	if m.ToolName == "Bash" && !interrupted(result) {
		m.ExitCode, text = exitCode(text, m.IsError)
	}
	if !noOutputTools[m.ToolName] {
		m.Output = shorten(text, maxOutputBytes)
	}
	if m.IsError || result == nil {
		return
	}
	switch m.ToolName {
	case "WebSearch":
		m.Links = searchLinks(result)
	case "Edit", "MultiEdit", "Write":
		m.Change = fileChange(result)
	}
}

// exitCode reads a Bash result's exit code and returns the text without the
// "Exit code N" line. A failure without that line has no code.
func exitCode(text string, failed bool) (*int, string) {
	match := exitCodeLine.FindStringSubmatch(text)
	if match == nil {
		if failed {
			return nil, text
		}
		code := 0
		return &code, text
	}
	code, err := strconv.Atoi(match[1])
	if err != nil || code < 0 {
		return nil, text[len(match[0]):]
	}
	return &code, text[len(match[0]):]
}

// resultText returns a tool_result content given as a string or as blocks.
func resultText(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	var blocks []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &blocks) != nil {
		return ""
	}
	var texts []string
	for _, b := range blocks {
		if b.Type == "text" {
			texts = append(texts, b.Text)
		}
	}
	return strings.Join(texts, "\n")
}

func interrupted(result json.RawMessage) bool {
	var r struct {
		Interrupted bool `json:"interrupted"`
	}
	return json.Unmarshal(result, &r) == nil && r.Interrupted
}

func searchLinks(result json.RawMessage) []SearchLink {
	var r struct {
		Results []json.RawMessage `json:"results"`
	}
	if json.Unmarshal(result, &r) != nil {
		return nil
	}
	var links []SearchLink
	for _, raw := range r.Results {
		var group struct {
			Content []SearchLink `json:"content"`
		}
		if json.Unmarshal(raw, &group) != nil {
			continue // a text summary between result groups
		}
		for _, link := range group.Content {
			if len(links) == maxLinks {
				return links
			}
			if webURL(link.URL) {
				links = append(links, SearchLink{Title: shorten(link.Title, maxLinkTitleBytes), URL: link.URL})
			}
		}
	}
	return links
}

// webURL reports whether s is a bounded http or https address.
func webURL(s string) bool {
	return len(s) <= 2048 && (strings.HasPrefix(s, "https://") || strings.HasPrefix(s, "http://"))
}

func fileChange(result json.RawMessage) *FileChange {
	var r struct {
		Type    string  `json:"type"`
		File    string  `json:"filePath"` //nolint:tagliatelle // Claude Code key
		Content *string `json:"content"`
		Patch   []struct {
			Lines []string `json:"lines"`
		} `json:"structuredPatch"` //nolint:tagliatelle // Claude Code key
	}
	if json.Unmarshal(result, &r) != nil || r.File == "" {
		return nil
	}
	c := FileChange{File: filepath.Base(r.File)}
	for _, hunk := range r.Patch {
		for _, line := range hunk.Lines {
			switch {
			case strings.HasPrefix(line, "+"):
				c.Added++
			case strings.HasPrefix(line, "-"):
				c.Removed++
			}
		}
	}
	if r.Type == "create" && len(r.Patch) == 0 && r.Content != nil {
		c.Added = strings.Count(*r.Content, "\n")
		if *r.Content != "" && !strings.HasSuffix(*r.Content, "\n") {
			c.Added++
		}
	}
	return &c
}
