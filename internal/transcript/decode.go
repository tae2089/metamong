package transcript

import (
	"encoding/json"
	"strconv"
	"strings"
)

// Message roles and kinds (spec §4.6).
const (
	RoleUser      = "user"
	RoleAssistant = "assistant"
	KindText      = "text"
	KindTool      = "tool"
)

// Message is one chat message shown in the conversation view (spec §4.6).
// Tool input, tool output and thinking are never included.
type Message struct {
	ID       string `json:"id"`
	Role     string `json:"role"`
	Kind     string `json:"kind"`
	Text     string `json:"text"`
	ToolName string `json:"tool_name"`
	IsError  bool   `json:"is_error"`
}

// entry holds the only transcript line fields Metamong reads.
type entry struct {
	Type    string `json:"type"`
	UUID    string `json:"uuid"`
	IsMeta  bool   `json:"isMeta"` //nolint:tagliatelle // Claude Code key
	Message struct {
		Content json.RawMessage `json:"content"`
	} `json:"message"`
}

type block struct {
	Type      string `json:"type"`
	Text      string `json:"text"`
	ID        string `json:"id"`
	Name      string `json:"name"`
	ToolUseID string `json:"tool_use_id"`
	IsError   bool   `json:"is_error"`
}

// decoder turns transcript lines into messages. It remembers tool messages
// until their result arrives, so a failed result can mark them.
type decoder struct {
	tools map[string]Message // by tool_use id
}

// decode returns the messages one line adds or changes. A changed message
// keeps its ID.
func (d *decoder) decode(line []byte) []Message {
	var e entry
	if json.Unmarshal(line, &e) != nil || e.UUID == "" || e.IsMeta {
		return nil
	}
	if e.Type != RoleUser && e.Type != RoleAssistant {
		return nil
	}
	var s string
	if json.Unmarshal(e.Message.Content, &s) == nil {
		if e.Type != RoleUser || isCommand(s) {
			return nil
		}
		return []Message{{ID: messageID(e.UUID, 0), Role: RoleUser, Kind: KindText, Text: s}}
	}
	var blocks []block
	if json.Unmarshal(e.Message.Content, &blocks) != nil {
		return nil
	}
	var out []Message
	for i, b := range blocks {
		if m, ok := d.block(e.Type, messageID(e.UUID, i), b); ok {
			out = append(out, m)
		}
	}
	return out
}

func (d *decoder) block(role, id string, b block) (Message, bool) {
	switch {
	case b.Type == "text" && (role == RoleAssistant || !isCommand(b.Text)):
		return Message{ID: id, Role: role, Kind: KindText, Text: b.Text}, true
	case b.Type == "tool_use" && role == RoleAssistant:
		m := Message{ID: id, Role: RoleAssistant, Kind: KindTool, ToolName: b.Name}
		if d.tools == nil {
			d.tools = make(map[string]Message)
		}
		d.tools[b.ID] = m
		return m, true
	case b.Type == "tool_result" && role == RoleUser:
		m, ok := d.tools[b.ToolUseID]
		// A tool use has one result, so the entry is no longer needed.
		delete(d.tools, b.ToolUseID)
		if !ok || !b.IsError {
			return Message{}, false
		}
		m.IsError = true
		return m, true
	default:
		return Message{}, false
	}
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
