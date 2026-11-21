package transcript

import (
	"encoding/json"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Message roles and kinds (spec §4.6).
const (
	RoleUser      = "user"
	RoleAssistant = "assistant"
	KindText      = "text"
	KindTool      = "tool"
	KindCompact   = "compact"
	KindContext   = "context"
	KindThinking  = "thinking"
	KindTasks     = "tasks"
	// KindBackground carries the background tasks still running.
	KindBackground = "background"
	KindLimit      = "limit"
	// KindTitle carries Claude's AI title for the session. It is not shown
	// in the conversation; SplitTitle takes it out.
	KindTitle = "title"
)

// maxPendingTools bounds the tool start times kept while results are awaited.
const maxPendingTools = 1000

// maxThinkingBytes bounds the thinking text sent to the conversation view.
const maxThinkingBytes = 16 << 10

// contextUsageHeading starts the Markdown table Claude records after /context.
const contextUsageHeading = "## Context Usage\n"

// Message is one chat message shown in the conversation view (spec §4.6).
// Only successful, supported edits expose a bounded before/after preview.
type Message struct {
	ID                 string           `json:"id"`
	Role               string           `json:"role"`
	Kind               string           `json:"kind"`
	Text               string           `json:"text"`
	ToolName           string           `json:"tool_name"`
	ToolUseID          string           `json:"tool_use_id,omitempty"`
	ChangedPaths       []string         `json:"changed_paths,omitempty"`
	IsError            bool             `json:"is_error"`
	Completed          bool             `json:"completed,omitempty"`
	Model              string           `json:"model,omitempty"`
	InputFields        []string         `json:"input_fields,omitempty"`
	ResultBytes        int              `json:"result_bytes,omitempty"`
	ContextInputTokens int              `json:"context_input_tokens,omitempty"`
	Edit               *EditPreview     `json:"edit,omitempty"`
	Tasks              []Task           `json:"tasks,omitempty"`
	Background         []BackgroundTask `json:"background,omitempty"`
	Detail             string           `json:"detail,omitempty"`
	Output             string           `json:"output,omitempty"`
	ExitCode           *int             `json:"exit_code,omitempty"`
	DurationMS         int              `json:"duration_ms,omitempty"`
	Links              []SearchLink     `json:"links,omitempty"`
	Change             *FileChange      `json:"change,omitempty"`
	// At is when a text message was recorded, in UTC RFC 3339, or empty
	// when the line has no valid time.
	At string `json:"at,omitempty"`
}

// EditPreview contains the replacement text recorded by Claude.
type EditPreview struct {
	File   string `json:"file"`
	Before string `json:"before"`
	After  string `json:"after"`
}

// entry holds the only transcript line fields Metamong reads.
type entry struct {
	Subtype       string          `json:"subtype"`
	ToolUseResult json.RawMessage `json:"toolUseResult"` //nolint:tagliatelle // Claude Code key
	Type          string          `json:"type"`
	UUID          string          `json:"uuid"`
	IsMeta        bool            `json:"isMeta"`            //nolint:tagliatelle // Claude Code key
	IsAPIError    bool            `json:"isApiErrorMessage"` //nolint:tagliatelle // Claude Code key
	Error         string          `json:"error"`
	Timestamp     string          `json:"timestamp"`
	AITitle       string          `json:"aiTitle"` //nolint:tagliatelle // Claude Code key
	Message       struct {
		Content json.RawMessage `json:"content"`
		Model   string          `json:"model"`
		Usage   json.RawMessage `json:"usage"`
	} `json:"message"`
}

type block struct {
	Type      string          `json:"type"`
	Text      string          `json:"text"`
	Thinking  string          `json:"thinking"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	ToolUseID string          `json:"tool_use_id"`
	IsError   bool            `json:"is_error"`
	Input     json.RawMessage `json:"input"`
	Content   json.RawMessage `json:"content"`
}

// decoder turns transcript lines into messages. It remembers tool messages
// until their result arrives, so a failed result can mark them, and keeps
// Claude's task list with the task calls still waiting for a result.
type decoder struct {
	tools      map[string]Message   // by tool_use id
	toolStarts map[string]time.Time // by tool_use id
	taskCalls  map[string]taskCall  // by tool_use id
	tasks      []Task
	// backgroundCalls are calls that may start or stop a background task,
	// by tool_use id.
	backgroundCalls map[string]backgroundCall
	backgroundSeq   int
	background      []BackgroundTask
}

// decode returns the messages one line adds or changes. A changed message
// keeps its ID.
func (d *decoder) decode(line []byte) []Message {
	var e entry
	switch {
	case json.Unmarshal(line, &e) != nil:
		return nil
	case e.Type == "ai-title":
		return aiTitle(e)
	case e.UUID == "":
		return nil
	}
	return d.decodeEntry(e)
}

// decodeEntry decodes a conversation line that has a uuid.
func (d *decoder) decodeEntry(e entry) []Message {
	if e.Type == "system" && e.Subtype == "compact_boundary" {
		return []Message{{ID: messageID(e.UUID, 0), Role: "system", Kind: KindCompact}}
	}
	if e.IsMeta {
		return contextUsage(e)
	}
	if e.Type != RoleUser && e.Type != RoleAssistant {
		return nil
	}
	var s string
	if json.Unmarshal(e.Message.Content, &s) == nil {
		if e.Type != RoleUser {
			return nil
		}
		return d.userText(e, s)
	}
	var blocks []block
	if json.Unmarshal(e.Message.Content, &blocks) != nil {
		return nil
	}
	out := d.decodeBlocks(e, blocks)
	if usageLimit(e) {
		for i := range out {
			if out[i].Kind == KindText {
				out[i].Kind = KindLimit
			}
		}
	}
	return out
}

// userText decodes a user line whose content is plain text: a task
// notification, a slash command record, or the user's own message.
func (d *decoder) userText(e entry, s string) []Message {
	if isTaskNotification(s) {
		return d.taskNotification(s)
	}
	switch {
	case strings.HasPrefix(s, "<local-command-"):
		return nil
	case strings.HasPrefix(s, "<command-"):
		if s = commandText(s); s == "" {
			return nil
		}
	}
	return []Message{{ID: messageID(e.UUID, 0), Role: RoleUser, Kind: KindText, Text: s, At: recordedAt(lineTime(e))}}
}

// usageLimit reports whether e is the line Claude Code records when the
// account's usage limit stopped a response (spec §4.6). Its text is Claude's
// own, which names when the limit resets.
func usageLimit(e entry) bool {
	return e.Type == RoleAssistant && e.IsAPIError && e.Error == "rate_limit"
}

func (d *decoder) decodeBlocks(e entry, blocks []block) []Message {
	var out []Message
	var model string
	contextTokens := 0
	if e.Type == RoleAssistant {
		contextTokens = contextInputTokens(e.Message.Usage)
		if IsClaudeModelID(e.Message.Model) {
			model = e.Message.Model
		}
	}
	at := lineTime(e)
	tasksChanged, backgroundChanged := false, false
	// The line's toolUseResult belongs to a block only when it is the only one.
	var single json.RawMessage
	if len(blocks) == 1 {
		single = e.ToolUseResult
	}
	for i, b := range blocks {
		if d.trackTasks(e.Type, b, e.ToolUseResult) {
			tasksChanged = true
		}
		if d.trackBackground(e.Type, b, single) {
			backgroundChanged = true
		}
		m, ok := d.block(e.Type, messageID(e.UUID, i), b, contextTokens)
		if !ok {
			continue
		}
		if m.Kind == KindTool {
			d.decorateTool(&m, b, e, len(blocks) == 1, at)
		}
		if m.Kind == KindText {
			m.At = recordedAt(at)
		}
		if m.Kind == KindText && m.Role == RoleAssistant {
			m.Model = model
			m.ContextInputTokens = contextTokens
		}
		out = append(out, m)
	}
	if tasksChanged {
		out = append(out, d.tasksMessage())
	}
	if backgroundChanged {
		out = append(out, d.backgroundMessage())
	}
	return out
}

// decorateTool adds timing, result details and the Write preview to a tool
// message. The line's toolUseResult belongs to b only when the line has a
// single block.
func (d *decoder) decorateTool(m *Message, b block, e entry, single bool, at time.Time) {
	var result json.RawMessage
	if single {
		result = e.ToolUseResult
	}
	switch b.Type {
	case "tool_use":
		d.startedAt(b.ID, at)
	case "tool_result":
		d.finishTool(m, b, result, at)
	}
	if m.ToolName == "Write" && m.Completed && !m.IsError && single {
		m.Edit = writePreview(result)
	}
}

// lineTime returns when Claude wrote a line. A missing or bad timestamp
// returns zero: the tool shows no duration and the message no time (spec §4.6).
func lineTime(e entry) time.Time {
	at, err := time.Parse(time.RFC3339Nano, e.Timestamp)
	if err != nil {
		return time.Time{}
	}
	return at
}

// recordedAt formats a line time for the chat, or returns empty for zero.
func recordedAt(at time.Time) string {
	if at.IsZero() {
		return ""
	}
	return at.UTC().Format(time.RFC3339)
}

func contextInputTokens(raw json.RawMessage) int {
	var usage struct {
		Input   int32 `json:"input_tokens"`
		Created int32 `json:"cache_creation_input_tokens"`
		Reused  int32 `json:"cache_read_input_tokens"`
	}
	if json.Unmarshal(raw, &usage) != nil || usage.Input < 0 || usage.Created < 0 || usage.Reused < 0 {
		return 0
	}
	total := int64(usage.Input) + int64(usage.Created) + int64(usage.Reused)
	if total > 1<<31-1 {
		return 0
	}
	return int(total)
}

var modelID = regexp.MustCompile(`^claude-(?:opus|sonnet|haiku|fable)-[0-9][a-z0-9-]{0,60}(?:\[1m\])?$`)

// IsClaudeModelID identifies a versioned model ID reported by Claude.
func IsClaudeModelID(id string) bool { return modelID.MatchString(id) }

// LastModel returns the newest model reported by an assistant response.
func LastModel(messages []Message) string {
	for _, message := range slices.Backward(messages) {
		if message.Model != "" {
			return message.Model
		}
	}
	return ""
}

func (d *decoder) block(role, id string, b block, contextTokens int) (Message, bool) {
	switch {
	case b.Type == "text" && (role == RoleAssistant || !isCommand(b.Text)):
		return Message{ID: id, Role: role, Kind: KindText, Text: b.Text}, true
	case b.Type == "thinking" && role == RoleAssistant && strings.TrimSpace(b.Thinking) != "":
		return Message{ID: id, Role: role, Kind: KindThinking, Text: shorten(b.Thinking, maxThinkingBytes)}, true
	case b.Type == "tool_use" && role == RoleAssistant:
		return d.startTool(id, b, contextTokens), true
	case b.Type == "tool_result" && role == RoleUser:
		m, ok := d.tools[b.ToolUseID]
		delete(d.tools, b.ToolUseID)
		if !ok {
			return Message{}, false
		}
		m.Completed = true
		m.IsError = b.IsError
		if m.IsError {
			m.Edit = nil
		}
		m.ResultBytes = len(b.Content)
		return m, true
	default:
		return Message{}, false
	}
}

// shorten cuts s to at most limit bytes on a rune boundary and marks the cut
// with an ellipsis.
func shorten(s string, limit int) string {
	if len(s) <= limit {
		return s
	}
	const mark = "…"
	cut := limit - len(mark)
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut] + mark
}

// startedAt remembers when a tool started, for its duration. When
// maxPendingTools starts wait for a result that never came, it forgets them
// all, so those tools show no duration and later tools still do.
func (d *decoder) startedAt(id string, at time.Time) {
	if d.toolStarts == nil {
		d.toolStarts = make(map[string]time.Time)
	}
	if len(d.toolStarts) >= maxPendingTools {
		clear(d.toolStarts)
	}
	d.toolStarts[id] = at
}

func (d *decoder) startTool(id string, b block, contextTokens int) Message {
	m := Message{ID: id, Role: RoleAssistant, Kind: KindTool, ToolName: b.Name, ToolUseID: b.ID, ContextInputTokens: contextTokens}
	var fields map[string]json.RawMessage
	if json.Unmarshal(b.Input, &fields) == nil {
		for key := range fields {
			switch key {
			case "command", "file_path", "offset", "limit", "pattern", "query", "url",
				"old_string", "new_string", "content", "questions", "prompt", "edits":
				m.InputFields = append(m.InputFields, key)
			}
		}
		slices.Sort(m.InputFields)
		if b.Name == "Edit" {
			m.Edit = editPreview(fields)
		}
		m.Detail = toolDetail(fields)
	}
	if d.tools == nil {
		d.tools = make(map[string]Message)
	}
	d.tools[b.ID] = m
	m.Edit = nil
	return m
}

func editPreview(fields map[string]json.RawMessage) *EditPreview {
	var file string
	var before, after *string
	if json.Unmarshal(fields["file_path"], &file) != nil ||
		json.Unmarshal(fields["old_string"], &before) != nil ||
		json.Unmarshal(fields["new_string"], &after) != nil ||
		before == nil || after == nil {
		return nil
	}
	return boundedEdit(file, *before, *after)
}

func writePreview(raw json.RawMessage) *EditPreview {
	var result struct {
		Type     string  `json:"type"`
		File     string  `json:"filePath"` //nolint:tagliatelle // Claude Code key
		Content  *string `json:"content"`
		Original *string `json:"originalFile"` //nolint:tagliatelle // Claude Code key
	}
	if json.Unmarshal(raw, &result) != nil || result.Content == nil {
		return nil
	}
	switch result.Type {
	case "create":
		return boundedEdit(result.File, "", *result.Content)
	case "update":
		if result.Original != nil {
			return boundedEdit(result.File, *result.Original, *result.Content)
		}
	}
	return nil
}

func boundedEdit(file, before, after string) *EditPreview {
	if file == "" || len(before)+len(after) > 8192 {
		return nil
	}
	for segment := range strings.SplitSeq(filepath.ToSlash(file), "/") {
		name := strings.ToLower(segment)
		if strings.HasPrefix(name, ".") || strings.Contains(name, "secret") || strings.Contains(name, "credential") {
			return nil
		}
	}
	switch strings.ToLower(filepath.Ext(file)) {
	case ".key", ".pem", ".env", ".p12", ".pfx", ".kdbx":
		return nil
	}
	return &EditPreview{File: filepath.Base(file), Before: before, After: after}
}

// contextUsage returns the /context result card for a meta user record, or
// nil for any other meta record.
func contextUsage(e entry) []Message {
	var s string
	if e.Type != RoleUser || json.Unmarshal(e.Message.Content, &s) != nil || !strings.HasPrefix(s, contextUsageHeading) {
		return nil
	}
	return []Message{{ID: messageID(e.UUID, 0), Role: "system", Kind: KindContext, Text: s}}
}

// commandText returns the slash command a command record shows as the user's
// question, such as "/context" or "/self-review again", or "" for any other
// command record such as local command output.
func commandText(s string) string {
	name := strings.TrimSpace(tagText(s, "command-name"))
	if !strings.HasPrefix(name, "/") {
		return ""
	}
	if args := strings.TrimSpace(tagText(s, "command-args")); args != "" {
		return name + " " + args
	}
	return name
}

// tagText returns the text between <tag> and </tag> in s, or "".
func tagText(s, tag string) string {
	_, rest, ok := strings.Cut(s, "<"+tag+">")
	if !ok {
		return ""
	}
	text, _, _ := strings.Cut(rest, "</"+tag+">")
	return text
}

// isCommand reports whether user text is a slash command record.
func isCommand(s string) bool {
	return strings.HasPrefix(s, "<command-") || strings.HasPrefix(s, "<local-command-")
}

func messageID(uuid string, i int) string {
	return uuid + ":" + strconv.Itoa(i)
}

// collector builds one batch. A message whose ID is already in the batch
// replaces that message in place.
type collector struct {
	msgs  []Message
	index map[string]int
}

func (c *collector) add(ms []Message) {
	for _, m := range ms {
		if i, ok := c.index[m.ID]; ok {
			c.msgs[i] = m
			continue
		}
		if c.index == nil {
			c.index = make(map[string]int)
		}
		c.index[m.ID] = len(c.msgs)
		c.msgs = append(c.msgs, m)
	}
}

// aiTitle returns the title Claude Code wrote for the session. The line has
// no uuid, so every title shares one ID.
func aiTitle(e entry) []Message {
	text := strings.TrimSpace(e.AITitle)
	if text == "" {
		return nil
	}
	return []Message{{ID: "ai-title", Role: "system", Kind: KindTitle, Text: text}}
}

// SplitTitle returns msgs without title messages, and the text of the last
// title, or "" when there is none. It does not change msgs.
func SplitTitle(msgs []Message) ([]Message, string) {
	title := ""
	rest := make([]Message, 0, len(msgs))
	for _, m := range msgs {
		if m.Kind == KindTitle {
			title = m.Text
			continue
		}
		rest = append(rest, m)
	}
	return rest, title
}
