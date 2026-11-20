package session

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
)

const (
	permissionWait               = 60 * time.Second
	permissionHookTimeoutSeconds = 75
)

// PermissionRequest describes a tool invocation the user may authorize once.
type PermissionRequest struct {
	ID        string           `json:"id"`
	Tool      string           `json:"tool,omitempty"`
	Command   string           `json:"command"`
	ExpiresAt time.Time        `json:"expires_at"`
	Questions []ChoiceQuestion `json:"questions,omitempty"`
}

var errPermissionUnavailable = errors.New("permission request is no longer available")

type permissionChoice struct {
	behavior string
	input    map[string]json.RawMessage
	result   chan error
}

type pendingPermission struct {
	request       PermissionRequest
	choice        chan permissionChoice
	done          <-chan struct{}
	claimed       bool
	questionInput json.RawMessage
}

func (p *pendingPermission) expired() bool {
	select {
	case <-p.done:
		return true
	default:
		return !time.Now().Before(p.request.ExpiresAt)
	}
}

type permissions struct {
	mu      sync.Mutex
	chat    bool
	closed  bool
	pending map[string]*pendingPermission
	changed func()
}

func newPermissions(changed func()) *permissions {
	return &permissions{pending: make(map[string]*pendingPermission), changed: changed}
}

func (p *permissions) notify() {
	if p.changed != nil {
		p.changed()
	}
}

// Chat permission cards show the whole input, so inputs larger than this go to
// Claude's own prompt instead: padding must not push part of a command out of view.
const (
	maxPermissionDetailBytes = 8 << 10
	maxPermissionDetailLines = 64
)

func permissionDetails(body []byte) (string, string) {
	var hook struct {
		Tool  string          `json:"tool_name"`
		Input json.RawMessage `json:"tool_input"`
	}
	if json.Unmarshal(body, &hook) != nil {
		return "", ""
	}
	var details string
	switch hook.Tool {
	case "Bash":
		var input struct {
			Command string `json:"command"`
		}
		if json.Unmarshal(hook.Input, &input) != nil {
			return "", ""
		}
		details = input.Command
	case "Edit", "Write", "MultiEdit":
		var input struct {
			Path string `json:"file_path"`
		}
		var formatted bytes.Buffer
		if json.Unmarshal(hook.Input, &input) != nil || input.Path == "" ||
			json.Indent(&formatted, hook.Input, "", "  ") != nil {
			return "", ""
		}
		details = formatted.String()
	default:
		return "", ""
	}
	if len(details) > maxPermissionDetailBytes || strings.Count(details, "\n") >= maxPermissionDetailLines {
		return "", ""
	}
	for _, r := range details {
		if r != '\n' && r != '\t' && (unicode.IsControl(r) || unicode.Is(unicode.Cf, r)) {
			return "", ""
		}
	}
	return hook.Tool, details
}

func (p *permissions) handle(ctx context.Context, w http.ResponseWriter, tool, command string) {
	p.wait(ctx, w, PermissionRequest{Tool: tool, Command: command}, nil)
}

func (p *permissions) wait(ctx context.Context, w http.ResponseWriter, request PermissionRequest, questionInput json.RawMessage) {
	id, err := randomHex(16)
	if err != nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	ctx, cancel := context.WithTimeout(ctx, permissionWait)
	defer cancel()
	deadline, _ := ctx.Deadline()
	request.ID, request.ExpiresAt = id, deadline
	item := &pendingPermission{
		request:       request,
		questionInput: questionInput,
		choice:        make(chan permissionChoice, 1),
		done:          ctx.Done(),
	}
	p.mu.Lock()
	if p.closed || !p.chat || ctx.Err() != nil {
		p.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
		return
	}
	p.pending[id] = item
	p.mu.Unlock()
	p.notify()

	var choice permissionChoice
	select {
	case choice = <-item.choice:
	case <-ctx.Done():
	}
	p.mu.Lock()
	closed := p.closed
	p.mu.Unlock()
	outcome := errPermissionUnavailable
	if choice.behavior == "" || closed || ctx.Err() != nil {
		w.WriteHeader(http.StatusNoContent)
	} else {
		outcome = writePermissionResponse(w, choice)
	}
	p.mu.Lock()
	delete(p.pending, id)
	// A decision can be claimed just as the context expires.
	if choice.result == nil && item.claimed {
		select {
		case choice = <-item.choice:
		default:
		}
	}
	p.mu.Unlock()
	if choice.result != nil {
		choice.result <- outcome
	}
	p.notify()
}

func writePermissionResponse(w http.ResponseWriter, choice permissionChoice) error {
	response := http.NewResponseController(w)
	// Bound response I/O so a stalled hook cannot hold a UI call open.
	_ = response.SetWriteDeadline(time.Now().Add(2 * time.Second))
	w.Header().Set("Content-Type", "application/json")
	output := map[string]any{
		"hookEventName": "PermissionRequest",
		"decision":      map[string]string{"behavior": choice.behavior},
	}
	if choice.input != nil {
		output = map[string]any{"hookEventName": "PreToolUse", "permissionDecision": "allow", "updatedInput": choice.input}
	}
	err := json.NewEncoder(w).Encode(map[string]any{"hookSpecificOutput": output})
	if err != nil {
		return err
	}
	if err := response.Flush(); !errors.Is(err, http.ErrNotSupported) {
		return err
	}
	return nil
}

func (p *permissions) list() []PermissionRequest {
	p.mu.Lock()
	defer p.mu.Unlock()
	list := make([]PermissionRequest, 0, len(p.pending))
	for _, item := range p.pending {
		if !item.claimed && !item.expired() {
			list = append(list, item.request)
		}
	}
	slices.SortFunc(list, func(a, b PermissionRequest) int { return a.ExpiresAt.Compare(b.ExpiresAt) })
	return list
}

func (p *permissions) resolve(id, behavior string) error {
	if behavior != "allow" && behavior != "deny" {
		return errors.New("invalid permission decision")
	}
	return p.choose(id, behavior, nil)
}

func (p *permissions) choose(id, behavior string, answers map[string][]string) error {
	p.mu.Lock()
	item := p.pending[id]
	if p.closed || !p.chat || item == nil || item.claimed || item.expired() {
		p.mu.Unlock()
		return errPermissionUnavailable
	}
	var input map[string]json.RawMessage
	if item.questionInput != nil || answers != nil {
		var err error
		input, err = questionAnswer(item, answers)
		if err != nil {
			p.mu.Unlock()
			return err
		}
	}
	item.claimed = true
	result := make(chan error, 1)
	item.choice <- permissionChoice{behavior: behavior, input: input, result: result}
	p.mu.Unlock()
	return <-result
}

func (p *permissions) setChat(chat bool) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return ErrClosed
	}
	if !chat {
		for _, item := range p.pending {
			if item.claimed {
				return errors.New("permission response is still in progress")
			}
		}
		for _, item := range p.pending {
			item.claimed = true
			item.choice <- permissionChoice{}
		}
	}
	p.chat = chat
	return nil
}

func (p *permissions) close() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.closed = true
	for _, item := range p.pending {
		if !item.claimed {
			item.claimed = true
			item.choice <- permissionChoice{}
		}
	}
}

// Permissions returns the session's pending decisions.
func (s *Session) Permissions() []PermissionRequest { return s.status.permissions.list() }

// ResolvePermission delivers a one-time decision to the original hook.
func (s *Session) ResolvePermission(id, decision string) error {
	return s.status.permissions.resolve(id, decision)
}

// SetChatPermissions selects whether supported permissions are offered in chat.
func (s *Session) SetChatPermissions(chat bool) error { return s.status.permissions.setChat(chat) }

// WaitingForConfirmation reports whether text submission would target a wait.
func (s *Session) WaitingForConfirmation() bool {
	s.status.mu.Lock()
	blocked := s.status.last == StatusBlocked
	s.status.mu.Unlock()
	p := s.status.permissions
	p.mu.Lock()
	defer p.mu.Unlock()
	return blocked || len(p.pending) != 0
}

// ChatHandlesPermissions reports whether raw user input belongs in chat.
func (s *Session) ChatHandlesPermissions() bool {
	p := s.status.permissions
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.chat
}
