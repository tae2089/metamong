// Package desktop joins Pi RPC agent sessions to the desktop app.
//
// It does not import Wails. main passes the Wails event manager in as an
// Emitter, binds SessionService, and calls Controller from app lifecycle hooks
// and frontend event listeners. No bound method takes a path, command line
// argument, or environment variable from the WebView.
package desktop

import (
	"encoding/json"
	"errors"

	"github.com/tae2089/metamong/internal/pisession"
	"github.com/tae2089/metamong/internal/sessionstore"
	"github.com/tae2089/metamong/internal/surface"
	"github.com/tae2089/metamong/internal/toolapi"
)

// Event names shared with the frontend.
const (
	EventAgentStatus        = "agent:status"
	EventInputClosed        = "input:closed"
	EventChatMessages       = "chat:messages"
	EventPermissionsChanged = "permission:changed"
	EventSessionChanged     = "session:changed"
	EventFormSubmit         = "form:submit"
	EventFormCancel         = "form:cancel"
	EventFormRejected       = "form:rejected"
)

// StatusClosed is the final status emitted when a session tab is closed.
const StatusClosed pisession.Status = "closed"

const (
	// MaxSessions is how many sessions may run at once.
	MaxSessions = 8
	// MaxSendBytes is the largest text Send accepts.
	MaxSendBytes = 64 << 10
	// TitleRunes is how many runes of the first user message make the tab title.
	TitleRunes = 40
	// DefaultTitle is empty so the frontend renders its localized label.
	DefaultTitle = ""
)

// Sentinel errors returned by Controller and SessionService.
var (
	ErrUnknownSession  = errors.New("unknown session")
	ErrNotRunning      = errors.New("session not running")
	ErrNotExited       = errors.New("session has not exited")
	ErrTooManySessions = errors.New("too many running sessions")
	ErrClosed          = errors.New("desktop controller closed")
	ErrInvalidText     = errors.New("invalid text")
	ErrRestore         = errors.New("cannot restore session")
)

// Emitter sends an event to the frontend. The Wails event manager satisfies it.
type Emitter interface {
	Emit(name string, data ...any) bool
}

// Saver writes and removes saved sessions. *sessionstore.Dir satisfies it.
type Saver interface {
	Save(r sessionstore.Record) error
	Delete(sessionID string) error
}

// SettingsProvider supplies user defaults and provider credentials for new Pi sessions.
type SettingsProvider interface {
	Defaults() (provider, model, thinking, permMode string)
	WorkDir() string
	ExtraEnv() []string
}

// Config configures NewController.
type Config struct {
	Launcher    pisession.AgentLauncher
	Emitter     Emitter
	Dir         string
	SessionDir  string
	Saver       Saver
	Attachments *AttachmentRoot
	Settings    SettingsProvider
}

// AgentStatus is the agent:status payload.
type AgentStatus struct {
	SessionID string           `json:"session_id"`
	Status    pisession.Status `json:"status"`
}

// InputClosed is the input:closed payload.
type InputClosed struct {
	SessionID string              `json:"session_id"`
	SurfaceID string              `json:"surface_id"`
	Revision  uint64              `json:"revision"`
	Status    toolapi.InputStatus `json:"status"`
}

// ToolCallItem describes one tool invocation inside an assistant chat message.
type ToolCallItem struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Args       string `json:"args,omitempty"`
	Output     string `json:"output,omitempty"`
	Running    bool   `json:"running,omitempty"`
	IsError    bool   `json:"is_error,omitempty"`
	DurationMs int64  `json:"duration_ms,omitempty"`
}

// ChatMessage is one user, assistant, or system entry rendered in the chat pane.
type ChatMessage struct {
	ID         string         `json:"id"`
	Role       string         `json:"role"`
	Text       string         `json:"text"`
	Thinking   string         `json:"thinking,omitempty"`
	Timestamp  string         `json:"timestamp,omitempty"`
	DurationMs int64          `json:"duration_ms,omitempty"`
	Streaming  bool           `json:"streaming,omitempty"`
	IsError    bool           `json:"is_error,omitempty"`
	Compacted  bool           `json:"compacted,omitempty"`
	Tools      []ToolCallItem `json:"tools,omitempty"`
}

// ChatMessages is the chat:messages event payload.
type ChatMessages struct {
	SessionID string        `json:"session_id"`
	Replace   bool          `json:"replace"`
	Messages  []ChatMessage `json:"messages"`
}

// PermissionRequest is a pending tool_call or extension UI prompt waiting for
// user action in the chat pane.
type PermissionRequest struct {
	ID      string   `json:"id"`
	Tool    string   `json:"tool,omitempty"`
	Detail  string   `json:"detail,omitempty"`
	Title   string   `json:"title,omitempty"`
	Method  string   `json:"method"`
	Options []string `json:"options,omitempty"`
}

// ModelOption is one model entry returned by AvailableModels.
type ModelOption struct {
	Provider      string `json:"provider"`
	ID            string `json:"id"`
	Name          string `json:"name"`
	Reasoning     bool   `json:"reasoning"`
	ContextWindow int    `json:"context_window"`
}

// UsageInfo summarizes token usage and cost for a session.
type UsageInfo struct {
	InputTokens   int     `json:"input_tokens"`
	OutputTokens  int     `json:"output_tokens"`
	CacheRead     int     `json:"cache_read"`
	CacheWrite    int     `json:"cache_write"`
	TotalTokens   int     `json:"total_tokens"`
	ContextWindow int     `json:"context_window,omitempty"`
	Cost          float64 `json:"cost,omitempty"`
}

// ComposerCommand is one slash command or skill candidate in the chat composer.
type ComposerCommand struct {
	Name        string `json:"name"`
	Kind        string `json:"kind"`
	Description string `json:"description,omitempty"`
}

// SurfaceRef identifies one surface at a confirmed revision for deletion.
type SurfaceRef struct {
	ID       string `json:"id"`
	Revision uint64 `json:"revision"`
}

// UserSurfaceInput is the writable subset of a canvas surface accepted from
// the frontend for user-authored cards and snapshot restoration.
type UserSurfaceInput struct {
	ID      string          `json:"id"`
	Kind    surface.Kind    `json:"kind"`
	Title   string          `json:"title,omitempty"`
	Page    string          `json:"page,omitempty"`
	Display surface.Display `json:"display,omitempty"`
	Layout  *surface.Layout `json:"layout,omitempty"`
	Payload json.RawMessage `json:"payload"`
}

// SessionInfo is the session:changed payload and one SessionService.List entry.
type SessionInfo struct {
	SessionID      string           `json:"session_id"`
	Title          string           `json:"title"`
	Status         pisession.Status `json:"status"`
	Provider       string           `json:"provider,omitempty"`
	ModelID        string           `json:"model_id,omitempty"`
	ModelName      string           `json:"model_name,omitempty"`
	ThinkingLevel  string           `json:"thinking_level,omitempty"`
	PermissionMode string           `json:"permission_mode,omitempty"`
	CanFork        bool             `json:"can_fork,omitempty"`
	Usage          *UsageInfo       `json:"usage,omitempty"`
	Warnings       []string         `json:"warnings"`
}

// FormSubmit is the form:submit payload from the frontend.
type FormSubmit struct {
	SessionID string         `json:"session_id"`
	SurfaceID string         `json:"surface_id"`
	Revision  uint64         `json:"revision"`
	Values    map[string]any `json:"values"`
}

// FormCancel is the form:cancel payload from the frontend.
type FormCancel struct {
	SessionID string `json:"session_id"`
	SurfaceID string `json:"surface_id"`
	Revision  uint64 `json:"revision"`
}

// FormRejected is the form:rejected payload emitted when submit/cancel cannot
// be matched to a pending request.
type FormRejected struct {
	SessionID string `json:"session_id"`
	SurfaceID string `json:"surface_id"`
	Revision  uint64 `json:"revision"`
}
