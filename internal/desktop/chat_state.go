package desktop

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/tae2089/metamong/internal/pirpc"
)

// chatState maintains the structured chat message list for one Pi session by
// folding Pi RPC streaming events and get_messages snapshots.
type chatState struct {
	messages  []ChatMessage
	nextSeq   int
	activeIdx int // index of currently streaming assistant message, or -1
	turnStart time.Time
	toolIndex map[string]toolLoc
	lastUsage *UsageInfo
}

type toolLoc struct {
	msgIdx  int
	toolIdx int
}

func newChatState() *chatState {
	return &chatState{
		activeIdx: -1,
		toolIndex: make(map[string]toolLoc),
	}
}

func (cs *chatState) snapshot() []ChatMessage {
	out := make([]ChatMessage, len(cs.messages))
	for i, m := range cs.messages {
		if len(m.Tools) > 0 {
			tools := make([]ToolCallItem, len(m.Tools))
			copy(tools, m.Tools)
			m.Tools = tools
		}
		out[i] = m
	}
	return out
}

func (cs *chatState) clear() {
	cs.messages = nil
	cs.activeIdx = -1
	cs.toolIndex = make(map[string]toolLoc)
}

func (cs *chatState) nextID(prefix string) string {
	cs.nextSeq++
	return prefix + "-" + strconv.Itoa(cs.nextSeq)
}

// loadFromRPC replaces the chat history from Pi's get_messages response.
func (cs *chatState) loadFromRPC(rawMessages []json.RawMessage) {
	cs.clear()
	for _, raw := range rawMessages {
		var hdr struct {
			Role string `json:"role"`
		}
		if json.Unmarshal(raw, &hdr) != nil {
			continue
		}
		switch hdr.Role {
		case "user":
			if m, ok := decodePiUserMessage(raw, cs.nextID("u")); ok {
				cs.messages = append(cs.messages, m)
			}
		case "assistant":
			if m, ok := decodePiAssistantMessage(raw, cs.nextID("a")); ok {
				idx := len(cs.messages)
				cs.messages = append(cs.messages, m)
				for ti, tc := range m.Tools {
					if tc.ID != "" {
						cs.toolIndex[tc.ID] = toolLoc{msgIdx: idx, toolIdx: ti}
					}
				}
			}
		case "toolResult":
			cs.applyToolResult(raw)
		}
	}
}

type sessionFileEntry struct {
	Type     string          `json:"type"`
	ID       string          `json:"id"`
	ParentID string          `json:"parentId"`
	Message  json.RawMessage `json:"message"`
}

// loadFromSessionFile preloads the active branch of a saved Pi JSONL session file
// so restored sessions show their conversation history before Pi is restarted.
func (cs *chatState) loadFromSessionFile(path string) {
	if path == "" {
		return
	}
	f, err := os.Open(filepath.Clean(path)) // #nosec G304 -- path is a saved Pi session file
	if err != nil {
		return
	}
	defer func() { _ = f.Close() }()

	if msgs := parseSessionBranch(f); len(msgs) > 0 {
		cs.loadFromRPC(msgs)
	}
}

func parseSessionBranch(r io.Reader) []json.RawMessage {
	const maxLineBytes = 4 * 1024 * 1024
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64*1024), maxLineBytes)

	byID := make(map[string]sessionFileEntry)
	var leafID string
	var unlinked []json.RawMessage

	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var e sessionFileEntry
		if json.Unmarshal([]byte(line), &e) != nil {
			continue
		}
		if e.ID != "" {
			byID[e.ID] = e
			leafID = e.ID
		} else if e.Type == "message" && len(e.Message) > 0 {
			unlinked = append(unlinked, e.Message)
		}
	}

	if leafID == "" {
		return unlinked
	}
	return walkSessionBranch(byID, leafID)
}

func walkSessionBranch(byID map[string]sessionFileEntry, leafID string) []json.RawMessage {
	visited := make(map[string]bool)
	var branch []json.RawMessage
	for cur := leafID; cur != "" && !visited[cur]; {
		visited[cur] = true
		e, ok := byID[cur]
		if !ok {
			break
		}
		if e.Type == "message" && len(e.Message) > 0 {
			branch = append(branch, e.Message)
		}
		cur = e.ParentID
	}
	slices.Reverse(branch)
	return branch
}

// applyEvent folds one Pi RPC session event into chatState. It returns true
// when the visible message list changed and should be emitted to the frontend.
func (cs *chatState) applyEvent(ev pirpc.Event) (changed bool, usage *UsageInfo) {
	switch ev.Type {
	case "message_start":
		return cs.onMessageStart(ev.Raw), nil
	case "message_update":
		return cs.onMessageUpdate(ev.Raw)
	case "message_end":
		return cs.onMessageEnd(ev.Raw), nil
	case "tool_execution_start":
		return cs.onToolStart(ev.Raw), nil
	case "tool_execution_update":
		return cs.onToolUpdate(ev.Raw), nil
	case "tool_execution_end":
		return cs.onToolEnd(ev.Raw), nil
	case "compaction_end":
		return cs.onCompactionEnd(ev.Raw), nil
	case "agent_settled":
		if cs.activeIdx >= 0 && cs.activeIdx < len(cs.messages) {
			cs.messages[cs.activeIdx].Streaming = false
			if cs.messages[cs.activeIdx].DurationMs == 0 && !cs.turnStart.IsZero() {
				cs.messages[cs.activeIdx].DurationMs = max(1, time.Since(cs.turnStart).Milliseconds())
			}
			cs.activeIdx = -1
			cs.turnStart = time.Time{}
			return true, nil
		}
	}
	return false, nil
}

func (cs *chatState) onMessageStart(raw json.RawMessage) bool {
	var body struct {
		Message json.RawMessage `json:"message"`
	}
	if json.Unmarshal(raw, &body) != nil {
		return false
	}
	var hdr struct {
		Role string `json:"role"`
	}
	if json.Unmarshal(body.Message, &hdr) != nil {
		return false
	}
	switch hdr.Role {
	case "user":
		if m, ok := decodePiUserMessage(body.Message, cs.nextID("u")); ok {
			cs.messages = append(cs.messages, m)
			return true
		}
	case "assistant":
		m, ok := decodePiAssistantMessage(body.Message, cs.nextID("a"))
		if !ok {
			m = ChatMessage{
				ID:        cs.nextID("a"),
				Role:      "assistant",
				Timestamp: time.Now().UTC().Format(time.RFC3339),
			}
		}
		m.Streaming = true
		cs.activeIdx = len(cs.messages)
		cs.turnStart = time.Now()
		cs.messages = append(cs.messages, m)
		return true
	}
	return false
}

func (cs *chatState) onMessageUpdate(raw json.RawMessage) (bool, *UsageInfo) {
	var body struct {
		Usage *struct {
			Input       int `json:"input"`
			Output      int `json:"output"`
			CacheRead   int `json:"cacheRead"`
			CacheWrite  int `json:"cacheWrite"`
			TotalTokens int `json:"totalTokens"`
			Cost        struct {
				Total float64 `json:"total"`
			} `json:"cost"`
		} `json:"usage"`
		AssistantMessageEvent struct {
			Type     string `json:"type"`
			Delta    string `json:"delta"`
			ID       string `json:"id"`
			ToolName string `json:"toolName"`
		} `json:"assistantMessageEvent"`
	}
	if json.Unmarshal(raw, &body) != nil {
		return false, nil
	}
	var usage *UsageInfo
	if body.Usage != nil && body.Usage.TotalTokens > 0 {
		u := &UsageInfo{
			InputTokens:  body.Usage.Input,
			OutputTokens: body.Usage.Output,
			CacheRead:    body.Usage.CacheRead,
			CacheWrite:   body.Usage.CacheWrite,
			TotalTokens:  body.Usage.TotalTokens,
			Cost:         body.Usage.Cost.Total,
		}
		cs.lastUsage = u
		usage = u
	}
	if cs.activeIdx < 0 || cs.activeIdx >= len(cs.messages) {
		return false, usage
	}
	msg := &cs.messages[cs.activeIdx]
	ame := body.AssistantMessageEvent
	switch ame.Type {
	case "text_delta":
		msg.Text += ame.Delta
		return true, usage
	case "thinking_delta":
		msg.Thinking += ame.Delta
		return true, usage
	case "toolcall_start":
		if ame.ID != "" && ame.ToolName != "" {
			if _, exists := cs.toolIndex[ame.ID]; !exists {
				ti := len(msg.Tools)
				msg.Tools = append(msg.Tools, ToolCallItem{ID: ame.ID, Name: ame.ToolName, Running: true})
				cs.toolIndex[ame.ID] = toolLoc{msgIdx: cs.activeIdx, toolIdx: ti}
				return true, usage
			}
		}
	}
	return false, usage
}

func (cs *chatState) elapsedMs(existing int64) int64 {
	if existing > 0 || cs.turnStart.IsZero() {
		return existing
	}
	return max(1, time.Since(cs.turnStart).Milliseconds())
}

func (cs *chatState) finishAssistantMessage(rawMsg json.RawMessage) {
	prevID := cs.messages[cs.activeIdx].ID
	prevTools := cs.messages[cs.activeIdx].Tools
	if decoded, ok := decodePiAssistantMessage(rawMsg, prevID); ok {
		decoded.Streaming = false
		decoded.DurationMs = cs.elapsedMs(decoded.DurationMs)
		decoded.Tools = mergeTools(prevTools, decoded.Tools)
		cs.messages[cs.activeIdx] = decoded
		for ti, tc := range decoded.Tools {
			if tc.ID != "" {
				cs.toolIndex[tc.ID] = toolLoc{msgIdx: cs.activeIdx, toolIdx: ti}
			}
		}
	} else {
		cs.messages[cs.activeIdx].Streaming = false
		cs.messages[cs.activeIdx].DurationMs = cs.elapsedMs(cs.messages[cs.activeIdx].DurationMs)
	}
	cs.activeIdx = -1
	cs.turnStart = time.Time{}
}

func (cs *chatState) onMessageEnd(raw json.RawMessage) bool {
	var body struct {
		Message json.RawMessage `json:"message"`
	}
	if json.Unmarshal(raw, &body) != nil {
		return false
	}
	var hdr struct {
		Role string `json:"role"`
	}
	if json.Unmarshal(body.Message, &hdr) != nil {
		return false
	}
	if hdr.Role == "assistant" && cs.activeIdx >= 0 && cs.activeIdx < len(cs.messages) {
		cs.finishAssistantMessage(body.Message)
		return true
	}
	if hdr.Role == "toolResult" {
		return cs.applyToolResult(body.Message)
	}
	return false
}

func (cs *chatState) onToolStart(raw json.RawMessage) bool {
	var body struct {
		ToolCallID string          `json:"toolCallId"`
		ToolName   string          `json:"toolName"`
		Args       json.RawMessage `json:"args"`
	}
	if json.Unmarshal(raw, &body) != nil || body.ToolCallID == "" {
		return false
	}
	argsStr := formatToolArgs(body.Args)
	if loc, ok := cs.toolIndex[body.ToolCallID]; ok && loc.msgIdx < len(cs.messages) && loc.toolIdx < len(cs.messages[loc.msgIdx].Tools) {
		tc := &cs.messages[loc.msgIdx].Tools[loc.toolIdx]
		tc.Name = body.ToolName
		tc.Args = argsStr
		tc.Running = true
		return true
	}
	targetIdx := cs.lastAssistantIdx()
	if targetIdx < 0 {
		cs.messages = append(cs.messages, ChatMessage{
			ID:        cs.nextID("a"),
			Role:      "assistant",
			Timestamp: time.Now().UTC().Format(time.RFC3339),
		})
		targetIdx = len(cs.messages) - 1
	}
	ti := len(cs.messages[targetIdx].Tools)
	cs.messages[targetIdx].Tools = append(cs.messages[targetIdx].Tools, ToolCallItem{
		ID:      body.ToolCallID,
		Name:    body.ToolName,
		Args:    argsStr,
		Running: true,
	})
	cs.toolIndex[body.ToolCallID] = toolLoc{msgIdx: targetIdx, toolIdx: ti}
	return true
}

func (cs *chatState) onToolUpdate(raw json.RawMessage) bool {
	var body struct {
		ToolCallID    string          `json:"toolCallId"`
		PartialResult json.RawMessage `json:"partialResult"`
	}
	if json.Unmarshal(raw, &body) != nil {
		return false
	}
	if loc, ok := cs.toolIndex[body.ToolCallID]; ok && loc.msgIdx < len(cs.messages) && loc.toolIdx < len(cs.messages[loc.msgIdx].Tools) {
		if txt := extractResultText(body.PartialResult); txt != "" {
			cs.messages[loc.msgIdx].Tools[loc.toolIdx].Output = txt
			return true
		}
	}
	return false
}

func (cs *chatState) onToolEnd(raw json.RawMessage) bool {
	var body struct {
		ToolCallID string          `json:"toolCallId"`
		Result     json.RawMessage `json:"result"`
		IsError    bool            `json:"isError"`
		DurationMs int64           `json:"durationMs"`
	}
	if json.Unmarshal(raw, &body) != nil {
		return false
	}
	if loc, ok := cs.toolIndex[body.ToolCallID]; ok && loc.msgIdx < len(cs.messages) && loc.toolIdx < len(cs.messages[loc.msgIdx].Tools) {
		tc := &cs.messages[loc.msgIdx].Tools[loc.toolIdx]
		tc.Running = false
		tc.IsError = body.IsError
		tc.DurationMs = body.DurationMs
		if txt := extractResultText(body.Result); txt != "" {
			tc.Output = txt
		}
		return true
	}
	return false
}

func (cs *chatState) onCompactionEnd(raw json.RawMessage) bool {
	var body struct {
		Aborted bool `json:"aborted"`
	}
	if json.Unmarshal(raw, &body) == nil && !body.Aborted {
		cs.messages = append(cs.messages, ChatMessage{
			ID:        cs.nextID("sys"),
			Role:      "system",
			Text:      "Conversation compacted",
			Compacted: true,
			Timestamp: time.Now().UTC().Format(time.RFC3339),
		})
		return true
	}
	return false
}

func (cs *chatState) lastAssistantIdx() int {
	if cs.activeIdx >= 0 && cs.activeIdx < len(cs.messages) {
		return cs.activeIdx
	}
	for i, msg := range slices.Backward(cs.messages) {
		if msg.Role == "assistant" {
			return i
		}
	}
	return -1
}

func (cs *chatState) applyToolResult(raw json.RawMessage) bool {
	var body struct {
		ToolCallID string          `json:"toolCallId"`
		Content    json.RawMessage `json:"content"`
		IsError    bool            `json:"isError"`
	}
	if json.Unmarshal(raw, &body) != nil || body.ToolCallID == "" {
		return false
	}
	loc, ok := cs.toolIndex[body.ToolCallID]
	if !ok || loc.msgIdx >= len(cs.messages) || loc.toolIdx >= len(cs.messages[loc.msgIdx].Tools) {
		return false
	}
	tc := &cs.messages[loc.msgIdx].Tools[loc.toolIdx]
	tc.Running = false
	tc.IsError = body.IsError
	if txt := extractContentBlocksText(body.Content); txt != "" {
		tc.Output = txt
	}
	return true
}

func decodePiUserMessage(raw json.RawMessage, id string) (ChatMessage, bool) {
	var body struct {
		Content   json.RawMessage `json:"content"`
		Timestamp int64           `json:"timestamp"`
	}
	if json.Unmarshal(raw, &body) != nil {
		return ChatMessage{}, false
	}
	text := extractUserContent(body.Content)
	if text == "" {
		return ChatMessage{}, false
	}
	return ChatMessage{
		ID:        id,
		Role:      "user",
		Text:      text,
		Timestamp: formatMillis(body.Timestamp),
	}, true
}

func decodePiAssistantMessage(raw json.RawMessage, id string) (ChatMessage, bool) {
	var body struct {
		Content      []json.RawMessage `json:"content"`
		StopReason   string            `json:"stopReason"`
		ErrorMessage string            `json:"errorMessage"`
		Timestamp    int64             `json:"timestamp"`
		DurationMs   int64             `json:"durationMs"`
	}
	if json.Unmarshal(raw, &body) != nil {
		return ChatMessage{}, false
	}
	var textParts []string
	var thinkParts []string
	var tools []ToolCallItem
	for _, blockRaw := range body.Content {
		var blk struct {
			Type      string          `json:"type"`
			Text      string          `json:"text"`
			Thinking  string          `json:"thinking"`
			ID        string          `json:"id"`
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if json.Unmarshal(blockRaw, &blk) != nil {
			continue
		}
		switch blk.Type {
		case "text":
			if blk.Text != "" {
				textParts = append(textParts, blk.Text)
			}
		case "thinking":
			if blk.Thinking != "" {
				thinkParts = append(thinkParts, blk.Thinking)
			}
		case "toolCall":
			tools = append(tools, ToolCallItem{
				ID:   blk.ID,
				Name: blk.Name,
				Args: formatToolArgs(blk.Arguments),
			})
		}
	}
	isErr := body.StopReason == "error" || body.ErrorMessage != ""
	text := strings.Join(textParts, "\n")
	if isErr && body.ErrorMessage != "" && text == "" {
		text = body.ErrorMessage
	}
	return ChatMessage{
		ID:         id,
		Role:       "assistant",
		Text:       text,
		Thinking:   strings.Join(thinkParts, "\n"),
		Timestamp:  formatMillis(body.Timestamp),
		DurationMs: body.DurationMs,
		IsError:    isErr,
		Tools:      tools,
	}, true
}

func extractUserContent(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	return extractContentBlocksText(raw)
}

func extractResultText(raw json.RawMessage) string {
	var body struct {
		Content json.RawMessage `json:"content"`
	}
	if json.Unmarshal(raw, &body) != nil {
		return ""
	}
	return extractContentBlocksText(body.Content)
}

func extractContentBlocksText(raw json.RawMessage) string {
	var blocks []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &blocks) != nil {
		return ""
	}
	var parts []string
	for _, b := range blocks {
		if b.Type == "text" && b.Text != "" {
			parts = append(parts, b.Text)
		}
	}
	return strings.Join(parts, "\n")
}

func formatToolArgs(raw json.RawMessage) string {
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	var m map[string]any
	if json.Unmarshal(raw, &m) == nil {
		if cmd, ok := m["command"].(string); ok && cmd != "" {
			return cmd
		}
		if p, ok := m["path"].(string); ok && p != "" {
			return p
		}
		if id, ok := m["surface_id"].(string); ok && id != "" {
			return id
		}
	}
	s := strings.TrimSpace(string(raw))
	if len(s) > 240 {
		return s[:240] + "…"
	}
	return s
}

func mergeTools(prev, next []ToolCallItem) []ToolCallItem {
	if len(next) == 0 {
		return prev
	}
	byID := make(map[string]ToolCallItem, len(prev))
	for _, t := range prev {
		if t.ID != "" {
			byID[t.ID] = t
		}
	}
	out := make([]ToolCallItem, len(next))
	for i, t := range next {
		if old, ok := byID[t.ID]; ok {
			if t.Output == "" {
				t.Output = old.Output
			}
			if t.DurationMs == 0 {
				t.DurationMs = old.DurationMs
			}
			if !t.IsError {
				t.IsError = old.IsError
			}
			t.Running = old.Running
		}
		out[i] = t
	}
	return out
}

func formatMillis(ms int64) string {
	if ms <= 0 {
		return time.Now().UTC().Format(time.RFC3339)
	}
	return time.UnixMilli(ms).UTC().Format(time.RFC3339)
}

func formatPermissionSummary(req pirpc.ExtensionUIRequest) PermissionRequest {
	pr := PermissionRequest{
		ID:      req.ID,
		Title:   req.Title,
		Method:  req.Method,
		Options: req.Options,
	}
	var meta struct {
		Kind   string `json:"kind"`
		Tool   string `json:"tool"`
		Detail string `json:"detail"`
	}
	if json.Unmarshal([]byte(req.Title), &meta) == nil && meta.Kind == "metamong_permission" {
		pr.Tool = meta.Tool
		pr.Detail = meta.Detail
		pr.Title = fmt.Sprintf("Allow %s?", meta.Tool)
	} else if req.Message != "" {
		pr.Detail = req.Message
	}
	return pr
}
