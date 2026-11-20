package transcript

import (
	"encoding/json"
	"regexp"
	"slices"
	"strings"
)

// backgroundMessageID is the fixed ID of the background task list message,
// so each update replaces the list in place.
const backgroundMessageID = "background"

// Background task limits (spec §4.6).
const (
	maxBackground          = 100
	maxBackgroundCalls     = 100
	maxBackgroundNameBytes = 200
)

// notificationPrefix starts the user line Claude Code records when a
// background task ends.
const notificationPrefix = "<task-notification>"

var (
	backgroundID       = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	notificationID     = regexp.MustCompile(`<task-id>([A-Za-z0-9_-]{1,64})</task-id>`)
	notificationStatus = regexp.MustCompile(`<status>([a-z_]{1,32})</status>`)
)

// BackgroundTask is a command or subagent Claude runs in the background.
type BackgroundTask struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// backgroundCall is a tool call that may start or stop a background task,
// kept until its result arrives.
type backgroundCall struct {
	name   string // shown name of a task the call may start
	stopID string // task the call stops, for TaskStop and KillShell
	seq    int    // order the call was made, to forget the oldest first
}

// trackBackground updates the background task list from one transcript
// block. result is the line's toolUseResult when it belongs to b. It
// reports whether the list changed.
func (d *decoder) trackBackground(role string, b block, result json.RawMessage) bool {
	switch {
	case b.Type == "tool_use" && role == RoleAssistant:
		d.rememberBackgroundCall(b)
	case b.Type == "tool_result" && role == RoleUser:
		call, ok := d.backgroundCalls[b.ToolUseID]
		delete(d.backgroundCalls, b.ToolUseID)
		if !ok || b.IsError {
			return false
		}
		if call.stopID != "" {
			return d.endBackground(call.stopID)
		}
		return d.startBackground(call.name, result)
	}
	return false
}

// rememberBackgroundCall keeps a call that may start or stop a background
// task until its result arrives. At most maxBackgroundCalls wait; past that
// the oldest is forgotten, since a call whose result never came would
// otherwise block new ones.
func (d *decoder) rememberBackgroundCall(b block) {
	var fields map[string]json.RawMessage
	if json.Unmarshal(b.Input, &fields) != nil {
		return
	}
	var call backgroundCall
	switch b.Name {
	case "Bash", "Agent", "Task":
		call.name = backgroundName(b.Name, fields)
	case "TaskStop":
		_ = json.Unmarshal(fields["task_id"], &call.stopID) // a missing ID leaves stopID empty
	case "KillShell":
		_ = json.Unmarshal(fields["shell_id"], &call.stopID) // a missing ID leaves stopID empty
	default:
		return
	}
	if call.name == "" && !backgroundID.MatchString(call.stopID) {
		return
	}
	if d.backgroundCalls == nil {
		d.backgroundCalls = make(map[string]backgroundCall)
	}
	if len(d.backgroundCalls) >= maxBackgroundCalls {
		d.forgetOldestBackgroundCall()
	}
	d.backgroundSeq++
	call.seq = d.backgroundSeq
	d.backgroundCalls[b.ID] = call
}

// forgetOldestBackgroundCall drops the oldest call still waiting, whose
// result most likely never comes, so new calls are still tracked.
func (d *decoder) forgetOldestBackgroundCall() {
	oldest, seq := "", 0
	for id, call := range d.backgroundCalls {
		if oldest == "" || call.seq < seq {
			oldest, seq = id, call.seq
		}
	}
	delete(d.backgroundCalls, oldest)
}

// backgroundName is the input description, else the tool detail, else the
// tool name.
func backgroundName(tool string, fields map[string]json.RawMessage) string {
	var name string
	if json.Unmarshal(fields["description"], &name) != nil || name == "" {
		name = toolDetail(fields)
	}
	if name == "" {
		name = tool
	}
	return shorten(name, maxBackgroundNameBytes)
}

// startBackground adds the task a tool result says now runs in the
// background, forgetting the oldest task when the list is full.
func (d *decoder) startBackground(name string, result json.RawMessage) bool {
	var out struct {
		BackgroundTaskID string `json:"backgroundTaskId"` //nolint:tagliatelle // Claude Code key
		Status           string `json:"status"`
		AgentID          string `json:"agentId"` //nolint:tagliatelle // Claude Code key
	}
	if json.Unmarshal(result, &out) != nil {
		return false
	}
	id := out.BackgroundTaskID
	if id == "" && out.Status == "async_launched" {
		id = out.AgentID
	}
	if !backgroundID.MatchString(id) || slices.ContainsFunc(d.background, func(t BackgroundTask) bool { return t.ID == id }) {
		return false
	}
	if len(d.background) == maxBackground {
		d.background = slices.Delete(d.background, 0, 1)
	}
	d.background = append(d.background, BackgroundTask{ID: id, Name: name})
	return true
}

func (d *decoder) endBackground(id string) bool {
	n := len(d.background)
	d.background = slices.DeleteFunc(d.background, func(t BackgroundTask) bool { return t.ID == id })
	return len(d.background) != n
}

// taskNotification ends the task a <task-notification> line reports as
// finished: any status but running or pending. The line itself is never
// shown as a message.
func (d *decoder) taskNotification(s string) []Message {
	id := notificationID.FindStringSubmatch(s)
	status := notificationStatus.FindStringSubmatch(s)
	if id == nil || status == nil {
		return nil
	}
	if status[1] == "running" || status[1] == "pending" || !d.endBackground(id[1]) {
		return nil
	}
	return []Message{d.backgroundMessage()}
}

func isTaskNotification(s string) bool {
	return strings.HasPrefix(s, notificationPrefix)
}

// backgroundMessage returns the background task list message. It copies
// the list so later changes do not reach messages already sent.
func (d *decoder) backgroundMessage() Message {
	return Message{ID: backgroundMessageID, Role: "system", Kind: KindBackground, Background: slices.Clone(d.background)}
}
