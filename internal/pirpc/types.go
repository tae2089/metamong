// Package pirpc communicates with a `pi --mode rpc` subprocess over
// newline-delimited JSON on stdin and stdout.
package pirpc

import (
	"encoding/json"
	"errors"
)

// ErrClosed is returned when a call is attempted on or interrupted by a closed
// RPC client.
var ErrClosed = errors.New("pi rpc client closed")

// Event is an asynchronous session event emitted by Pi on stdout.
type Event struct {
	Type string          `json:"type"`
	Raw  json.RawMessage `json:"-"`
}

// ExtensionUIRequest is emitted by Pi when an extension calls ctx.ui methods.
type ExtensionUIRequest struct {
	ID              string   `json:"id"`
	Method          string   `json:"method"`
	Title           string   `json:"title,omitempty"`
	Message         string   `json:"message,omitempty"`
	Options         []string `json:"options,omitempty"`
	Placeholder     string   `json:"placeholder,omitempty"`
	Prefill         string   `json:"prefill,omitempty"`
	Timeout         int      `json:"timeout,omitempty"`
	NotifyType      string   `json:"notifyType,omitempty"`
	StatusKey       string   `json:"statusKey,omitempty"`
	StatusText      string   `json:"statusText,omitempty"`
	WidgetKey       string   `json:"widgetKey,omitempty"`
	WidgetLines     []string `json:"widgetLines,omitempty"`
	WidgetPlacement string   `json:"widgetPlacement,omitempty"`
	Text            string   `json:"text,omitempty"`
}

// ExtensionUIResponse answers an ExtensionUIRequest dialog (select, confirm,
// input, editor).
type ExtensionUIResponse struct {
	ID        string `json:"id"`
	Value     string `json:"value,omitempty"`
	Confirmed *bool  `json:"confirmed,omitempty"`
	Cancelled bool   `json:"cancelled,omitempty"`
}

// ImageContent is a base64-encoded image attachment sent in prompt/steer/follow_up.
type ImageContent struct {
	Type     string `json:"type"`
	Data     string `json:"data"`
	MimeType string `json:"mimeType"`
}

// ModelInfo describes a model reported by Pi's get_state or get_available_models.
type ModelInfo struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Provider      string `json:"provider"`
	Reasoning     bool   `json:"reasoning"`
	ContextWindow int    `json:"contextWindow"`
	MaxTokens     int    `json:"maxTokens"`
}

// State is the payload of Pi's get_state response.
type State struct {
	Model                 *ModelInfo `json:"model,omitempty"`
	ThinkingLevel         string     `json:"thinkingLevel"`
	IsStreaming           bool       `json:"isStreaming"`
	IsCompacting          bool       `json:"isCompacting"`
	SteeringMode          string     `json:"steeringMode"`
	FollowUpMode          string     `json:"followUpMode"`
	SessionFile           string     `json:"sessionFile,omitempty"`
	SessionID             string     `json:"sessionId"`
	SessionName           string     `json:"sessionName,omitempty"`
	AutoCompactionEnabled bool       `json:"autoCompactionEnabled"`
	MessageCount          int        `json:"messageCount"`
	PendingMessageCount   int        `json:"pendingMessageCount"`
}

// ForkMessage is an entry returned by get_fork_messages.
type ForkMessage struct {
	EntryID string `json:"entryId"`
	Text    string `json:"text"`
}

// SlashCommand is an entry returned by get_commands.
type SlashCommand struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Source      string `json:"source"`
}

// TokenStats holds token usage totals from get_session_stats.
type TokenStats struct {
	Input      int `json:"input"`
	Output     int `json:"output"`
	CacheRead  int `json:"cacheRead"`
	CacheWrite int `json:"cacheWrite"`
	Total      int `json:"total"`
}

// SessionStats is the payload of get_session_stats.
type SessionStats struct {
	SessionFile      string     `json:"sessionFile,omitempty"`
	SessionID        string     `json:"sessionId"`
	UserMessages     int        `json:"userMessages"`
	AssistantMessage int        `json:"assistantMessages"`
	ToolCalls        int        `json:"toolCalls"`
	ToolResults      int        `json:"toolResults"`
	TotalMessages    int        `json:"totalMessages"`
	Tokens           TokenStats `json:"tokens"`
	Cost             float64    `json:"cost"`
}

// EventHandler receives asynchronous records from the Pi subprocess.
// Callbacks are invoked from the reader goroutine without holding internal locks.
type EventHandler interface {
	OnEvent(ev Event)
	OnExtensionUI(req ExtensionUIRequest)
	OnExit(err error)
}
