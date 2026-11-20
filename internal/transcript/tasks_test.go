package transcript

import (
	"slices"
	"strings"
	"testing"
)

// lastTasks returns the task list of the newest tasks message in ms.
func lastTasks(t *testing.T, ms []Message) []Task {
	t.Helper()
	for _, m := range slices.Backward(ms) {
		if m.Kind == KindTasks {
			if m.ID != tasksMessageID || m.Role != "system" {
				t.Fatalf("tasks message id/role = %q/%q", m.ID, m.Role)
			}
			return m.Tasks
		}
	}
	t.Fatal("no tasks message")
	return nil
}

func decodeAll(d *decoder, lines ...string) []Message {
	var out []Message
	for _, line := range lines {
		out = append(out, d.decode([]byte(line))...)
	}
	return out
}

func TestTodoWriteReplacesTheTaskList(t *testing.T) {
	var d decoder
	got := decodeAll(&d,
		`{"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"t1","name":"TodoWrite","input":{"todos":[{"content":"read","status":"completed","activeForm":"Reading"},{"content":"write","status":"in_progress","activeForm":"Writing"},{"content":"odd","status":"unknown"}]}}]}}`,
	)
	want := []Task{{ID: "1", Text: "read", Status: "completed"}, {ID: "2", Text: "write", Status: "in_progress"}}
	if tasks := lastTasks(t, got); !slices.Equal(tasks, want) {
		t.Fatalf("tasks = %+v, want %+v", tasks, want)
	}

	got = decodeAll(&d,
		`{"type":"assistant","uuid":"a2","message":{"content":[{"type":"tool_use","id":"t2","name":"TodoWrite","input":{"todos":"[{\"content\":\"ship\",\"status\":\"pending\"}]"}}]}}`,
	)
	want = []Task{{ID: "1", Text: "ship", Status: "pending"}}
	if tasks := lastTasks(t, got); !slices.Equal(tasks, want) {
		t.Fatalf("tasks from JSON string = %+v, want %+v", tasks, want)
	}
}

func TestTaskToolsBuildTheTaskList(t *testing.T) {
	var d decoder
	got := decodeAll(&d,
		`{"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"c1","name":"TaskCreate","input":{"subject":"plan","description":"d"}}]}}`,
		`{"type":"user","uuid":"u1","toolUseResult":{"task":{"id":"7","subject":"plan"}},"message":{"content":[{"type":"tool_result","tool_use_id":"c1","content":"ok"}]}}`,
		`{"type":"assistant","uuid":"a2","message":{"content":[{"type":"tool_use","id":"c2","name":"TaskCreate","input":{"subject":"build"}}]}}`,
		`{"type":"user","uuid":"u2","toolUseResult":{"task":{"id":"8","subject":"build"}},"message":{"content":[{"type":"tool_result","tool_use_id":"c2","content":"ok"}]}}`,
		`{"type":"assistant","uuid":"a3","message":{"content":[{"type":"tool_use","id":"c3","name":"TaskCreate","input":{"subject":"lost"}}]}}`,
		`{"type":"user","uuid":"u3","message":{"content":[{"type":"tool_result","tool_use_id":"c3","is_error":true,"content":"failed"}]}}`,
		`{"type":"assistant","uuid":"a4","message":{"content":[{"type":"tool_use","id":"p1","name":"TaskUpdate","input":{"taskId":"7","status":"in_progress","subject":"plan it"}}]}}`,
		`{"type":"user","uuid":"u4","message":{"content":[{"type":"tool_result","tool_use_id":"p1","content":"ok"}]}}`,
	)
	want := []Task{{ID: "7", Text: "plan it", Status: "in_progress"}, {ID: "8", Text: "build", Status: "pending"}}
	if tasks := lastTasks(t, got); !slices.Equal(tasks, want) {
		t.Fatalf("tasks = %+v, want %+v", tasks, want)
	}

	got = decodeAll(&d,
		`{"type":"assistant","uuid":"a5","message":{"content":[{"type":"tool_use","id":"p2","name":"TaskUpdate","input":{"taskId":"8","status":"completed"}}]}}`,
		`{"type":"user","uuid":"u5","message":{"content":[{"type":"tool_result","tool_use_id":"p2","is_error":true,"content":"no"}]}}`,
		`{"type":"assistant","uuid":"a6","message":{"content":[{"type":"tool_use","id":"p3","name":"TaskUpdate","input":{"taskId":"7","status":"deleted"}}]}}`,
		`{"type":"user","uuid":"u6","message":{"content":[{"type":"tool_result","tool_use_id":"p3","content":"ok"}]}}`,
	)
	want = []Task{{ID: "8", Text: "build", Status: "pending"}}
	if tasks := lastTasks(t, got); !slices.Equal(tasks, want) {
		t.Fatalf("tasks after failed update and delete = %+v, want %+v", tasks, want)
	}
}

func TestTaskListIsBounded(t *testing.T) {
	var todos []string
	for range 150 {
		todos = append(todos, `{"content":"`+strings.Repeat("가", 400)+`","status":"pending"}`)
	}
	var d decoder
	got := decodeAll(&d,
		`{"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"t1","name":"TodoWrite","input":{"todos":[`+strings.Join(todos, ",")+`]}}]}}`,
	)
	tasks := lastTasks(t, got)
	if len(tasks) != maxTasks {
		t.Fatalf("len(tasks) = %d, want %d", len(tasks), maxTasks)
	}
	if n := len(tasks[0].Text); n > maxTaskTextBytes || !strings.HasSuffix(tasks[0].Text, "…") {
		t.Fatalf("task text is %d bytes, want at most %d with an ellipsis", n, maxTaskTextBytes)
	}
}

func TestTaskListEdgeCases(t *testing.T) {
	t.Run("an empty TodoWrite clears the list", func(t *testing.T) {
		var d decoder
		decodeAll(&d, `{"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"t1","name":"TodoWrite","input":{"todos":[{"content":"x","status":"pending"}]}}]}}`)
		got := decodeAll(&d, `{"type":"assistant","uuid":"a2","message":{"content":[{"type":"tool_use","id":"t2","name":"TodoWrite","input":{"todos":[]}}]}}`)
		if tasks := lastTasks(t, got); len(tasks) != 0 {
			t.Fatalf("tasks = %+v, want none", tasks)
		}
	})
	t.Run("an update of an unknown task changes nothing", func(t *testing.T) {
		var d decoder
		got := decodeAll(&d,
			`{"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"p1","name":"TaskUpdate","input":{"taskId":"9","status":"completed"}}]}}`,
			`{"type":"user","uuid":"u1","message":{"content":[{"type":"tool_result","tool_use_id":"p1","content":"ok"}]}}`,
		)
		if slices.ContainsFunc(got, func(m Message) bool { return m.Kind == KindTasks }) {
			t.Fatalf("got a tasks message for an unknown task: %+v", got)
		}
	})
	t.Run("a created task without an id is not added", func(t *testing.T) {
		var d decoder
		got := decodeAll(&d,
			`{"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"c1","name":"TaskCreate","input":{"subject":"plan"}}]}}`,
			`{"type":"user","uuid":"u1","toolUseResult":{"task":{}},"message":{"content":[{"type":"tool_result","tool_use_id":"c1","content":"ok"}]}}`,
		)
		if slices.ContainsFunc(got, func(m Message) bool { return m.Kind == KindTasks }) {
			t.Fatalf("got a tasks message for a task without an id: %+v", got)
		}
	})
	t.Run("a long subject is shortened", func(t *testing.T) {
		var d decoder
		got := decodeAll(&d,
			`{"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"c1","name":"TaskCreate","input":{"subject":"`+strings.Repeat("a", 900)+`"}}]}}`,
			`{"type":"user","uuid":"u1","toolUseResult":{"task":{"id":"1"}},"message":{"content":[{"type":"tool_result","tool_use_id":"c1","content":"ok"}]}}`,
		)
		if tasks := lastTasks(t, got); len(tasks) != 1 || len(tasks[0].Text) > maxTaskTextBytes {
			t.Fatalf("tasks = %d items, first %d bytes", len(tasks), len(tasks[0].Text))
		}
	})
}
