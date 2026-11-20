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
	"unicode/utf8"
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
	// SessionAllow reports whether "allow_session" is a valid decision.
	SessionAllow bool `json:"session_allow,omitempty"`
}

var errPermissionUnavailable = errors.New("permission request is no longer available")

// Permission decisions (spec §4.6).
const (
	decisionAllow        = "allow"
	decisionAllowSession = "allow_session"
	decisionDeny         = "deny"
	maxDenyReasonBytes   = 500
)

// permissionChoice is the answer sent back to the waiting hook.
// questionInput answers the AskUserQuestion PreToolUse hook; the other
// fields fill a PermissionRequest decision.
type permissionChoice struct {
	behavior      string
	questionInput map[string]json.RawMessage
	updatedInput  json.RawMessage
	rules         []permissionRule
	message       string
	result        chan error
}

// permissionRule is one Claude permission rule in the hook's wire format.
type permissionRule struct {
	ToolName    string `json:"toolName"`              //nolint:tagliatelle // Claude wire field
	RuleContent string `json:"ruleContent,omitempty"` //nolint:tagliatelle // Claude wire field
}

// permissionOffer is what the chat shows for one PermissionRequest hook and
// what an allow sends back with it.
type permissionOffer struct {
	tool    string
	details string
	// input is returned as updatedInput on allow; ExitPlanMode needs it.
	input json.RawMessage
	// sessionRules are added for the session on "allow_session". None means
	// that decision is not offered.
	sessionRules []permissionRule
}

// choice turns a validated decision into the hook answer.
func (o permissionOffer) choice(decision, reason string) (permissionChoice, error) {
	switch decision {
	case decisionDeny:
		return permissionChoice{behavior: decisionDeny, message: reason}, nil
	case decisionAllowSession:
		if len(o.sessionRules) == 0 {
			return permissionChoice{}, errors.New("this request cannot be allowed for the session")
		}
		return permissionChoice{behavior: decisionAllow, updatedInput: o.input, rules: o.sessionRules}, nil
	default:
		return permissionChoice{behavior: decisionAllow, updatedInput: o.input}, nil
	}
}

type pendingPermission struct {
	request       PermissionRequest
	offer         permissionOffer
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
// A plan is Markdown text that the card lays out, so only its size is bounded.
const (
	maxPermissionDetailBytes = 8 << 10
	maxPermissionDetailLines = 64
	maxPlanBytes             = 64 << 10
)

// permissionDetails reads a PermissionRequest hook body. It reports false
// when the chat does not handle the request and Claude's own prompt should.
func permissionDetails(body []byte) (permissionOffer, bool) {
	var hook struct {
		Tool  string          `json:"tool_name"`
		Input json.RawMessage `json:"tool_input"`
	}
	if json.Unmarshal(body, &hook) != nil {
		return permissionOffer{}, false
	}
	var offer permissionOffer
	switch hook.Tool {
	case "Bash":
		var input struct {
			Command string `json:"command"`
		}
		if json.Unmarshal(hook.Input, &input) != nil {
			return permissionOffer{}, false
		}
		offer.details = input.Command
		if exactBashRule(input.Command) {
			offer.sessionRules = []permissionRule{{ToolName: "Bash", RuleContent: input.Command}}
		}
	case "Edit", "Write", "MultiEdit":
		var input struct {
			Path string `json:"file_path"`
		}
		var formatted bytes.Buffer
		if json.Unmarshal(hook.Input, &input) != nil || input.Path == "" ||
			json.Indent(&formatted, hook.Input, "", "  ") != nil {
			return permissionOffer{}, false
		}
		offer.details = formatted.String()
		// An Edit rule covers every built-in file editing tool.
		offer.sessionRules = []permissionRule{{ToolName: "Edit"}}
	case "ExitPlanMode":
		return planOffer(hook.Input)
	default:
		return permissionOffer{}, false
	}
	if len(offer.details) > maxPermissionDetailBytes || strings.Count(offer.details, "\n") >= maxPermissionDetailLines ||
		!plainText(offer.details) || strings.TrimSpace(offer.details) == "" {
		return permissionOffer{}, false
	}
	offer.tool = hook.Tool
	return offer, true
}

// planOffer reads ExitPlanMode's input. Allowing it must return the input.
func planOffer(raw json.RawMessage) (permissionOffer, bool) {
	var input struct {
		Plan string `json:"plan"`
	}
	if json.Unmarshal(raw, &input) != nil || strings.TrimSpace(input.Plan) == "" ||
		len(input.Plan) > maxPlanBytes || !plainText(input.Plan) {
		return permissionOffer{}, false
	}
	return permissionOffer{tool: "ExitPlanMode", details: input.Plan, input: raw}, true
}

// plainText reports whether s has no control or format characters other
// than newline and tab, which could hide part of the text.
func plainText(s string) bool {
	for _, r := range s {
		if r != '\n' && r != '\t' && (unicode.IsControl(r) || unicode.Is(unicode.Cf, r)) {
			return false
		}
	}
	return true
}

// exactBashRule reports whether a session rule with this command as its
// content allows exactly this command. Claude reads "*" as a wildcard and
// splits commands at shell operators, so such commands get no session rule.
func exactBashRule(command string) bool {
	return strings.TrimSpace(command) != "" && !strings.ContainsAny(command, "*&|;`()\n")
}

func (p *permissions) handle(ctx context.Context, w http.ResponseWriter, offer permissionOffer) {
	request := PermissionRequest{Tool: offer.tool, Command: offer.details, SessionAllow: len(offer.sessionRules) > 0}
	p.wait(ctx, w, request, offer, nil)
}

func (p *permissions) wait(
	ctx context.Context, w http.ResponseWriter, request PermissionRequest, offer permissionOffer, questionInput json.RawMessage,
) {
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
		offer:         offer,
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
	decision := map[string]any{"behavior": choice.behavior}
	if choice.updatedInput != nil {
		decision["updatedInput"] = choice.updatedInput
	}
	if len(choice.rules) > 0 {
		decision["updatedPermissions"] = []map[string]any{{
			"type": "addRules", "rules": choice.rules, "behavior": decisionAllow, "destination": "session",
		}}
	}
	if choice.message != "" {
		decision["message"] = choice.message
	}
	output := map[string]any{"hookEventName": "PermissionRequest", "decision": decision}
	if choice.questionInput != nil {
		output = map[string]any{"hookEventName": "PreToolUse", "permissionDecision": "allow", "updatedInput": choice.questionInput}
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

// resolve answers a permission request with "allow", "allow_session" or
// "deny". reason goes to Claude and is accepted only with "deny".
func (p *permissions) resolve(id, decision, reason string) error {
	switch {
	case decision != decisionAllow && decision != decisionAllowSession && decision != decisionDeny:
		return errors.New("invalid permission decision")
	case reason != "" && decision != decisionDeny:
		return errors.New("a reason is accepted only with deny")
	case len(reason) > maxDenyReasonBytes || !utf8.ValidString(reason):
		return errors.New("the deny reason must be valid UTF-8 of at most 500 bytes")
	}
	return p.choose(id, func(item *pendingPermission) (permissionChoice, error) {
		if item.questionInput != nil {
			return permissionChoice{}, errors.New("a question needs answers")
		}
		return item.offer.choice(decision, reason)
	})
}

// choose sends the choice that answer builds for a pending request.
func (p *permissions) choose(id string, answer func(*pendingPermission) (permissionChoice, error)) error {
	p.mu.Lock()
	item := p.pending[id]
	if p.closed || !p.chat || item == nil || item.claimed || item.expired() {
		p.mu.Unlock()
		return errPermissionUnavailable
	}
	choice, err := answer(item)
	if err != nil {
		p.mu.Unlock()
		return err
	}
	item.claimed = true
	result := make(chan error, 1)
	choice.result = result
	item.choice <- choice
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

// ResolvePermission delivers a one-time decision to the original hook:
// "allow", "allow_session" or "deny" with an optional reason (spec §4.6).
func (s *Session) ResolvePermission(id, decision, reason string) error {
	return s.status.permissions.resolve(id, decision, reason)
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
