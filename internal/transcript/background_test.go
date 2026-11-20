package transcript

import (
	"fmt"
	"slices"
	"strings"
	"testing"
)

// lastBackground returns the running background tasks of the newest
// background message in ms.
func lastBackground(t *testing.T, ms []Message) []BackgroundTask {
	t.Helper()
	for _, m := range slices.Backward(ms) {
		if m.Kind == KindBackground {
			if m.ID != backgroundMessageID || m.Role != "system" {
				t.Fatalf("background message id/role = %q/%q", m.ID, m.Role)
			}
			return m.Background
		}
	}
	t.Fatal("no background message")
	return nil
}

const (
	bashCall    = `{"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"b1","name":"Bash","input":{"command":"sleep 100","description":"Wait a while","run_in_background":true}}]}}`
	bashStarted = `{"type":"user","uuid":"u1","toolUseResult":{"stdout":"","backgroundTaskId":"bekl2u1j4"},"message":{"content":[{"type":"tool_result","tool_use_id":"b1","content":"Command running in background with ID: bekl2u1j4"}]}}`
	agentCall   = `{"type":"assistant","uuid":"a2","message":{"content":[{"type":"tool_use","id":"g1","name":"Agent","input":{"description":"Research MCP","prompt":"p"}}]}}`
	agentLaunch = `{"type":"user","uuid":"u2","toolUseResult":{"isAsync":true,"status":"async_launched","agentId":"a340d98","description":"Research MCP"},"message":{"content":[{"type":"tool_result","tool_use_id":"g1","content":"Async agent launched"}]}}`
)

func TestBackgroundTasks_ListRunningCommandsAndAgents(t *testing.T) {
	var d decoder
	got := decodeAll(&d, bashCall, bashStarted, agentCall, agentLaunch)
	want := []BackgroundTask{{ID: "bekl2u1j4", Name: "Wait a while"}, {ID: "a340d98", Name: "Research MCP"}}
	if tasks := lastBackground(t, got); !slices.Equal(tasks, want) {
		t.Fatalf("background = %+v, want %+v", tasks, want)
	}
}

func TestBackgroundTasks_NameFallsBackToDetailThenToolName(t *testing.T) {
	var d decoder
	got := decodeAll(&d,
		`{"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"b1","name":"Bash","input":{"command":"npm test"}}]}}`,
		`{"type":"user","uuid":"u1","toolUseResult":{"backgroundTaskId":"t1"},"message":{"content":[{"type":"tool_result","tool_use_id":"b1","content":"moved"}]}}`,
		`{"type":"assistant","uuid":"a2","message":{"content":[{"type":"tool_use","id":"g1","name":"Agent","input":{"prompt":"p"}}]}}`,
		`{"type":"user","uuid":"u2","toolUseResult":{"status":"async_launched","agentId":"t2"},"message":{"content":[{"type":"tool_result","tool_use_id":"g1","content":"ok"}]}}`,
		`{"type":"assistant","uuid":"a3","message":{"content":[{"type":"tool_use","id":"b3","name":"Bash","input":{"command":"x","description":"`+strings.Repeat("가", 100)+`"}}]}}`,
		`{"type":"user","uuid":"u3","toolUseResult":{"backgroundTaskId":"t3"},"message":{"content":[{"type":"tool_result","tool_use_id":"b3","content":"moved"}]}}`,
	)
	tasks := lastBackground(t, got)
	if len(tasks) != 3 || tasks[0].Name != "npm test" || tasks[1].Name != "Agent" {
		t.Fatalf("background = %+v", tasks)
	}
	if len(tasks[2].Name) > 200 || !strings.HasSuffix(tasks[2].Name, "…") {
		t.Fatalf("long name not shortened to 200 bytes: %d bytes", len(tasks[2].Name))
	}
}

func TestBackgroundTasks_NotificationEndsTaskAndIsHidden(t *testing.T) {
	var d decoder
	decodeAll(&d, bashCall, bashStarted, agentCall, agentLaunch)
	got := decodeAll(&d,
		`{"type":"user","uuid":"n1","message":{"content":"<task-notification>\n<task-id>a340d98</task-id>\n<tool-use-id>g1</tool-use-id>\n<status>completed</status>\n<summary>Agent finished</summary>\n</task-notification>"}}`,
	)
	for _, m := range got {
		if m.Kind == KindText {
			t.Fatalf("notification shown as a message: %+v", m)
		}
	}
	want := []BackgroundTask{{ID: "bekl2u1j4", Name: "Wait a while"}}
	if tasks := lastBackground(t, got); !slices.Equal(tasks, want) {
		t.Fatalf("background = %+v, want %+v", tasks, want)
	}
}

func TestBackgroundTasks_SuccessfulStopEndsTask(t *testing.T) {
	var d decoder
	decodeAll(&d, bashCall, bashStarted)
	got := decodeAll(&d,
		`{"type":"assistant","uuid":"a3","message":{"content":[{"type":"tool_use","id":"s1","name":"TaskStop","input":{"task_id":"bekl2u1j4"}}]}}`,
		`{"type":"user","uuid":"u3","message":{"content":[{"type":"tool_result","tool_use_id":"s1","content":"{\"message\":\"Successfully stopped task: bekl2u1j4\"}"}]}}`,
	)
	if tasks := lastBackground(t, got); len(tasks) != 0 {
		t.Fatalf("background after TaskStop = %+v, want none", tasks)
	}

	decodeAll(&d, bashCall, bashStarted)
	got = decodeAll(&d,
		`{"type":"assistant","uuid":"a4","message":{"content":[{"type":"tool_use","id":"s2","name":"KillShell","input":{"shell_id":"bekl2u1j4"}}]}}`,
		`{"type":"user","uuid":"u4","message":{"content":[{"type":"tool_result","tool_use_id":"s2","content":"killed"}]}}`,
	)
	if tasks := lastBackground(t, got); len(tasks) != 0 {
		t.Fatalf("background after KillShell = %+v, want none", tasks)
	}
}

func TestBackgroundTasks_FailedStopKeepsTask(t *testing.T) {
	var d decoder
	decodeAll(&d, bashCall, bashStarted)
	got := decodeAll(&d,
		`{"type":"assistant","uuid":"a3","message":{"content":[{"type":"tool_use","id":"s1","name":"TaskStop","input":{"task_id":"bekl2u1j4"}}]}}`,
		`{"type":"user","uuid":"u3","message":{"content":[{"type":"tool_result","tool_use_id":"s1","is_error":true,"content":"no such task"}]}}`,
	)
	for _, m := range got {
		if m.Kind == KindBackground {
			t.Fatalf("failed stop changed the list: %+v", m.Background)
		}
	}
}

func TestBackgroundTasks_RejectsInvalidIDs(t *testing.T) {
	var d decoder
	got := decodeAll(&d,
		`{"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"b1","name":"Bash","input":{"command":"x"}}]}}`,
		`{"type":"user","uuid":"u1","toolUseResult":{"backgroundTaskId":"bad id; rm"},"message":{"content":[{"type":"tool_result","tool_use_id":"b1","content":"moved"}]}}`,
		`{"type":"assistant","uuid":"a2","message":{"content":[{"type":"tool_use","id":"b2","name":"Bash","input":{"command":"x"}}]}}`,
		`{"type":"user","uuid":"u2","toolUseResult":{"backgroundTaskId":"`+strings.Repeat("a", 65)+`"},"message":{"content":[{"type":"tool_result","tool_use_id":"b2","content":"moved"}]}}`,
	)
	for _, m := range got {
		if m.Kind == KindBackground {
			t.Fatalf("invalid id listed: %+v", m.Background)
		}
	}
}

func TestBackgroundTasks_KeepsAtMost100ForgettingTheOldest(t *testing.T) {
	var d decoder
	var got []Message
	for i := range 101 {
		id := fmt.Sprintf("t%03d", i)
		got = decodeAll(&d,
			`{"type":"assistant","uuid":"a`+id+`","message":{"content":[{"type":"tool_use","id":"c`+id+`","name":"Bash","input":{"command":"x"}}]}}`,
			`{"type":"user","uuid":"u`+id+`","toolUseResult":{"backgroundTaskId":"`+id+`"},"message":{"content":[{"type":"tool_result","tool_use_id":"c`+id+`","content":"moved"}]}}`,
		)
	}
	tasks := lastBackground(t, got)
	if len(tasks) != 100 || tasks[0].ID != "t001" || tasks[99].ID != "t100" {
		t.Fatalf("len = %d, first = %+v, last = %+v", len(tasks), tasks[0], tasks[len(tasks)-1])
	}
}

func TestBackgroundTasks_RunningNotificationKeepsTask(t *testing.T) {
	var d decoder
	decodeAll(&d, bashCall, bashStarted)
	got := decodeAll(&d,
		`{"type":"user","uuid":"n1","message":{"content":"<task-notification>\n<task-id>bekl2u1j4</task-id>\n<status>running</status>\n</task-notification>"}}`,
	)
	if len(got) != 0 {
		t.Fatalf("running notification produced %+v, want nothing", got)
	}
}

func TestBackgroundTasks_AnyOtherStatusEndsTask(t *testing.T) {
	var d decoder
	decodeAll(&d, bashCall, bashStarted)
	got := decodeAll(&d,
		`{"type":"user","uuid":"n1","message":{"content":"<task-notification>\n<task-id>bekl2u1j4</task-id>\n<status>stopped</status>\n</task-notification>"}}`,
	)
	if tasks := lastBackground(t, got); len(tasks) != 0 {
		t.Fatalf("background = %+v, want none", tasks)
	}
}

func TestBackgroundTasks_UnknownIDsChangeNothing(t *testing.T) {
	var d decoder
	decodeAll(&d, bashCall, bashStarted)
	got := decodeAll(&d,
		`{"type":"user","uuid":"n1","message":{"content":"<task-notification>\n<task-id>other</task-id>\n<status>completed</status>\n</task-notification>"}}`,
		`{"type":"assistant","uuid":"a3","message":{"content":[{"type":"tool_use","id":"s1","name":"TaskStop","input":{"task_id":"other"}}]}}`,
		`{"type":"user","uuid":"u3","message":{"content":[{"type":"tool_result","tool_use_id":"s1","content":"ok"}]}}`,
	)
	for _, m := range got {
		if m.Kind == KindBackground {
			t.Fatalf("unknown id changed the list: %+v", m.Background)
		}
	}
}

func TestBackgroundTasks_DuplicateStartListedOnce(t *testing.T) {
	var d decoder
	got := decodeAll(&d, bashCall, bashStarted,
		`{"type":"assistant","uuid":"a2","message":{"content":[{"type":"tool_use","id":"b2","name":"Bash","input":{"command":"x"}}]}}`,
		`{"type":"user","uuid":"u2","toolUseResult":{"backgroundTaskId":"bekl2u1j4"},"message":{"content":[{"type":"tool_result","tool_use_id":"b2","content":"moved"}]}}`,
	)
	if tasks := lastBackground(t, got); len(tasks) != 1 {
		t.Fatalf("background = %+v, want one", tasks)
	}
}

func TestBackgroundTasks_MultiBlockResultIgnored(t *testing.T) {
	var d decoder
	got := decodeAll(&d,
		`{"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"b1","name":"Bash","input":{"command":"x"}},{"type":"tool_use","id":"b2","name":"Bash","input":{"command":"y"}}]}}`,
		`{"type":"user","uuid":"u1","toolUseResult":{"backgroundTaskId":"t1"},"message":{"content":[{"type":"tool_result","tool_use_id":"b1","content":"a"},{"type":"tool_result","tool_use_id":"b2","content":"b"}]}}`,
	)
	for _, m := range got {
		if m.Kind == KindBackground {
			t.Fatalf("multi-block result started a task: %+v", m.Background)
		}
	}
}

func TestBackgroundTasks_ForgetsOldestWaitingCall(t *testing.T) {
	var d decoder
	for i := range 101 {
		decodeAll(&d, fmt.Sprintf(`{"type":"assistant","uuid":"w%d","message":{"content":[{"type":"tool_use","id":"w%d","name":"Bash","input":{"command":"x"}}]}}`, i, i))
	}
	got := decodeAll(&d,
		`{"type":"user","uuid":"r","toolUseResult":{"backgroundTaskId":"late"},"message":{"content":[{"type":"tool_result","tool_use_id":"w100","content":"moved"}]}}`,
	)
	if tasks := lastBackground(t, got); len(tasks) != 1 || tasks[0].ID != "late" {
		t.Fatalf("background = %+v, want the newest call tracked", tasks)
	}
}
