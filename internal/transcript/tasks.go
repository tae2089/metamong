package transcript

import (
	"encoding/json"
	"slices"
	"strconv"
)

// tasksMessageID is the fixed ID of the task list message, so each update
// replaces the list in place.
const tasksMessageID = "tasks"

// Task list limits (spec §4.6).
const (
	maxTasks         = 100
	maxTaskTextBytes = 500
	maxTaskIDBytes   = 64
	maxTaskCalls     = 100
)

// Task is one item of the task list Claude keeps (spec §4.6).
type Task struct {
	ID     string `json:"id"`
	Text   string `json:"text"`
	Status string `json:"status"`
}

// taskCall is a TaskCreate or TaskUpdate call waiting for its result. It
// keeps only the bounded fields the list needs.
type taskCall struct {
	name    string
	taskID  string
	status  string
	subject string
}

// trackTasks updates the task list from one transcript block. It reports
// whether the list changed.
func (d *decoder) trackTasks(role string, b block, result json.RawMessage) bool {
	switch {
	case b.Type == "tool_use" && role == RoleAssistant:
		switch b.Name {
		case "TodoWrite":
			return d.setTodos(b.Input)
		case "TaskCreate", "TaskUpdate":
			d.rememberTaskCall(b)
		}
	case b.Type == "tool_result" && role == RoleUser:
		call, ok := d.taskCalls[b.ToolUseID]
		delete(d.taskCalls, b.ToolUseID)
		if !ok || b.IsError {
			return false
		}
		if call.name == "TaskCreate" {
			return d.createTask(call, result)
		}
		return d.updateTask(call)
	}
	return false
}

// rememberTaskCall keeps a task call until its result arrives. Calls whose
// result never comes stop being kept once maxTaskCalls are waiting.
func (d *decoder) rememberTaskCall(b block) {
	var in struct {
		TaskID  string `json:"taskId"` //nolint:tagliatelle // Claude Code key
		Status  string `json:"status"`
		Subject string `json:"subject"`
	}
	if json.Unmarshal(b.Input, &in) != nil || len(in.TaskID) > maxTaskIDBytes || len(d.taskCalls) >= maxTaskCalls {
		return
	}
	if d.taskCalls == nil {
		d.taskCalls = make(map[string]taskCall)
	}
	d.taskCalls[b.ID] = taskCall{name: b.Name, taskID: in.TaskID, status: in.Status, subject: shorten(in.Subject, maxTaskTextBytes)}
}

// setTodos replaces the list with TodoWrite's todos, given as an array or
// as a JSON string holding the array.
func (d *decoder) setTodos(input json.RawMessage) bool {
	var in struct {
		Todos json.RawMessage `json:"todos"`
	}
	if json.Unmarshal(input, &in) != nil {
		return false
	}
	raw := in.Todos
	var s string
	if json.Unmarshal(raw, &s) == nil {
		raw = json.RawMessage(s)
	}
	var todos []struct {
		Content string `json:"content"`
		Status  string `json:"status"`
	}
	if json.Unmarshal(raw, &todos) != nil {
		return false
	}
	tasks := []Task{}
	for _, todo := range todos {
		if len(tasks) == maxTasks {
			break
		}
		if validTaskStatus(todo.Status) {
			tasks = append(tasks, Task{ID: strconv.Itoa(len(tasks) + 1), Text: shorten(todo.Content, maxTaskTextBytes), Status: todo.Status})
		}
	}
	d.tasks = tasks
	return true
}

func (d *decoder) createTask(call taskCall, result json.RawMessage) bool {
	var out struct {
		Task struct {
			ID string `json:"id"`
		} `json:"task"`
	}
	if json.Unmarshal(result, &out) != nil || out.Task.ID == "" || len(out.Task.ID) > maxTaskIDBytes ||
		len(d.tasks) >= maxTasks {
		return false
	}
	d.tasks = append(d.tasks, Task{ID: out.Task.ID, Text: call.subject, Status: "pending"})
	return true
}

func (d *decoder) updateTask(call taskCall) bool {
	i := slices.IndexFunc(d.tasks, func(t Task) bool { return t.ID == call.taskID })
	if i < 0 {
		return false
	}
	before := d.tasks[i]
	switch {
	case call.status == "deleted":
		d.tasks = slices.Delete(d.tasks, i, i+1)
		return true
	case validTaskStatus(call.status):
		d.tasks[i].Status = call.status
	}
	if call.subject != "" {
		d.tasks[i].Text = call.subject
	}
	return d.tasks[i] != before
}

func validTaskStatus(status string) bool {
	return status == "pending" || status == "in_progress" || status == "completed"
}

// tasksMessage returns the task list message. It copies the list so later
// changes do not reach messages already sent.
func (d *decoder) tasksMessage() Message {
	return Message{ID: tasksMessageID, Role: "system", Kind: KindTasks, Tasks: slices.Clone(d.tasks)}
}
