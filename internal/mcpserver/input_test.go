package mcpserver_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/doodlincorp/metamong/internal/mcpserver"
	"github.com/doodlincorp/metamong/internal/surface"
)

type fakeNotifier struct {
	mu  sync.Mutex
	got []mcpserver.InputClosed
}

func (f *fakeNotifier) InputClosed(c mcpserver.InputClosed) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.got = append(f.got, c)
}

func (f *fakeNotifier) closed() []mcpserver.InputClosed {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]mcpserver.InputClosed(nil), f.got...)
}

type inputResult struct {
	Status string         `json:"status"`
	Values map[string]any `json:"values"`
}

type inputEnv struct {
	renderer *fakeRenderer
	notifier *fakeNotifier
	inputs   *mcpserver.Inputs
	cs       *mcp.ClientSession
}

func newInputEnv(t *testing.T) *inputEnv {
	t.Helper()
	env := &inputEnv{renderer: &fakeRenderer{}, notifier: &fakeNotifier{}}
	env.inputs = mcpserver.NewInputs(env.notifier)
	h, err := mcpserver.NewHandler(testToken, env.renderer, env.inputs)
	if err != nil {
		t.Fatalf("NewHandler() error = %v", err)
	}
	env.cs = connectHandler(t, h)
	t.Cleanup(env.inputs.CancelAll) // runs before the session closes, so a failed test does not hang
	return env
}

func formArgs(id string) map[string]any {
	return map[string]any{
		"surface_id": id,
		"title":      "Deploy",
		"payload":    []any{map[string]any{"version": "1.0"}},
	}
}

type callOutcome struct {
	res *mcp.CallToolResult
	err error
}

// startRequest calls request_input in the background and waits until the
// form reaches the renderer. It returns the rendered revision.
func (e *inputEnv) startRequest(t *testing.T, ctx context.Context, args map[string]any) (<-chan callOutcome, uint64) {
	t.Helper()
	before := len(e.renderer.rendered())
	done := make(chan callOutcome, 1)
	go func() {
		res, err := e.cs.CallTool(ctx, &mcp.CallToolParams{Name: "request_input", Arguments: args})
		done <- callOutcome{res: res, err: err}
	}()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if got := e.renderer.rendered(); len(got) > before {
			return done, uint64(len(got))
		}
		select {
		case out := <-done:
			t.Fatalf("request_input returned before rendering: res=%v err=%v", out.res, out.err)
		case <-time.After(5 * time.Millisecond):
		}
	}
	t.Fatal("request_input did not render the form")
	return nil, 0
}

func waitResult(t *testing.T, done <-chan callOutcome) inputResult {
	t.Helper()
	select {
	case out := <-done:
		if out.err != nil {
			t.Fatalf("CallTool() error = %v", out.err)
		}
		if out.res.IsError {
			t.Fatalf("CallTool() IsError = true, content = %v", textOf(out.res))
		}
		var r inputResult
		raw, _ := json.Marshal(out.res.StructuredContent)
		if err := json.Unmarshal(raw, &r); err != nil {
			t.Fatalf("structured content %s: %v", raw, err)
		}
		return r
	case <-time.After(5 * time.Second):
		t.Fatal("request_input did not return")
		return inputResult{}
	}
}

func TestNewHandler_RejectsNilInputs(t *testing.T) {
	if _, err := mcpserver.NewHandler(testToken, &fakeRenderer{}, nil); !errors.Is(err, mcpserver.ErrNilInputs) {
		t.Errorf("NewHandler(nil inputs) error = %v, want ErrNilInputs", err)
	}
}

func TestHandler_ListTools_IncludesRequestInput(t *testing.T) {
	env := newInputEnv(t)

	res, err := env.cs.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatalf("ListTools() error = %v", err)
	}
	for _, tool := range res.Tools {
		if tool.Name == "request_input" {
			return
		}
	}
	t.Errorf("ListTools() has no request_input; --allowedTools mcp__metamong__request_input depends on it")
}

func TestHandler_RequestInput_RendersA2UIForm(t *testing.T) {
	env := newInputEnv(t)

	args := formArgs("deploy")
	args["page"] = "Orders"
	done, rev := env.startRequest(t, context.Background(), args)

	s := env.renderer.rendered()[0]
	if s.ID != "deploy" || s.Kind != surface.KindA2UI || s.Title != "Deploy" || s.Input != surface.InputWaiting {
		t.Errorf("rendered surface = %+v, want waiting a2ui form deploy", s)
	}
	if !jsonEqual(t, s.Payload, `[{"version":"1.0"}]`) {
		t.Errorf("rendered payload = %s", s.Payload)
	}
	if s.Page != "Orders" || s.Display != surface.DisplayCard {
		t.Errorf("rendered form page = %q, display = %q", s.Page, s.Display)
	}
	if err := env.inputs.Cancel("deploy", rev); err != nil {
		t.Fatalf("Cancel() error = %v", err)
	}
	waitResult(t, done)
}

func TestHandler_RequestInput_SubmitReturnsValues(t *testing.T) {
	env := newInputEnv(t)
	done, rev := env.startRequest(t, context.Background(), formArgs("deploy"))

	if err := env.inputs.Submit("deploy", rev, map[string]any{"env": "qa"}); err != nil {
		t.Fatalf("Submit() error = %v", err)
	}

	got := waitResult(t, done)
	if got.Status != "submitted" || got.Values["env"] != "qa" {
		t.Errorf("result = %+v, want submitted with env=qa", got)
	}
	want := []mcpserver.InputClosed{{SurfaceID: "deploy", Revision: rev, Status: mcpserver.InputSubmitted}}
	if c := env.notifier.closed(); len(c) != 1 || c[0] != want[0] {
		t.Errorf("notified = %+v, want %+v", c, want)
	}
}

func TestHandler_RequestInput_CancelReturnsCancelled(t *testing.T) {
	env := newInputEnv(t)
	done, rev := env.startRequest(t, context.Background(), formArgs("deploy"))

	if err := env.inputs.Cancel("deploy", rev); err != nil {
		t.Fatalf("Cancel() error = %v", err)
	}

	got := waitResult(t, done)
	if got.Status != "cancelled" || got.Values != nil {
		t.Errorf("result = %+v, want cancelled without values", got)
	}
	if c := env.notifier.closed(); len(c) != 1 || c[0].Status != mcpserver.InputCancelled {
		t.Errorf("notified = %+v, want one cancelled", c)
	}
}

func TestHandler_RequestInput_TimeoutReturnsTimeout(t *testing.T) {
	env := newInputEnv(t)
	args := formArgs("deploy")
	args["timeout_seconds"] = 1
	done, rev := env.startRequest(t, context.Background(), args)

	got := waitResult(t, done)
	if got.Status != "timeout" {
		t.Errorf("result = %+v, want timeout", got)
	}
	if err := env.inputs.Submit("deploy", rev, map[string]any{}); !errors.Is(err, mcpserver.ErrNoPendingInput) {
		t.Errorf("Submit() after timeout error = %v, want ErrNoPendingInput", err)
	}
	if c := env.notifier.closed(); len(c) != 1 || c[0].Status != mcpserver.InputTimeout {
		t.Errorf("notified = %+v, want one timeout", c)
	}
}

func TestHandler_RequestInput_SameSurfaceCancelsPrevious(t *testing.T) {
	env := newInputEnv(t)
	first, oldRev := env.startRequest(t, context.Background(), formArgs("deploy"))
	second, newRev := env.startRequest(t, context.Background(), formArgs("deploy"))

	if got := waitResult(t, first); got.Status != "cancelled" {
		t.Errorf("first result = %+v, want cancelled", got)
	}
	if err := env.inputs.Submit("deploy", oldRev, map[string]any{"env": "old"}); !errors.Is(err, mcpserver.ErrNoPendingInput) {
		t.Errorf("Submit(old revision) error = %v, want ErrNoPendingInput", err)
	}
	if err := env.inputs.Submit("deploy", newRev, map[string]any{"env": "new"}); err != nil {
		t.Fatalf("Submit(new revision) error = %v", err)
	}
	if got := waitResult(t, second); got.Status != "submitted" || got.Values["env"] != "new" {
		t.Errorf("second result = %+v, want submitted env=new", got)
	}
}

func TestInputs_CancelAll_EndsEveryPendingRequest(t *testing.T) {
	env := newInputEnv(t)
	a, _ := env.startRequest(t, context.Background(), formArgs("a"))
	b, _ := env.startRequest(t, context.Background(), formArgs("b"))

	env.inputs.CancelAll()

	for name, done := range map[string]<-chan callOutcome{"a": a, "b": b} {
		if got := waitResult(t, done); got.Status != "cancelled" {
			t.Errorf("%s result = %+v, want cancelled", name, got)
		}
	}
}

func TestInputs_SubmitWithoutPendingRequest(t *testing.T) {
	inputs := mcpserver.NewInputs(&fakeNotifier{})

	if err := inputs.Submit("none", 1, map[string]any{}); !errors.Is(err, mcpserver.ErrNoPendingInput) {
		t.Errorf("Submit() error = %v, want ErrNoPendingInput", err)
	}
	if err := inputs.Cancel("none", 1); !errors.Is(err, mcpserver.ErrNoPendingInput) {
		t.Errorf("Cancel() error = %v, want ErrNoPendingInput", err)
	}
}

func TestHandler_RequestInput_ClientCancelEndsRequest(t *testing.T) {
	env := newInputEnv(t)
	ctx, cancel := context.WithCancel(context.Background())
	done, rev := env.startRequest(t, ctx, formArgs("deploy"))

	cancel()
	<-done

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if c := env.notifier.closed(); len(c) == 1 && c[0].Status == mcpserver.InputCancelled {
			if err := env.inputs.Submit("deploy", rev, map[string]any{}); !errors.Is(err, mcpserver.ErrNoPendingInput) {
				t.Errorf("Submit() after client cancel error = %v, want ErrNoPendingInput", err)
			}
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Errorf("notified = %+v, want one cancelled after client cancel", env.notifier.closed())
}

func TestHandler_RequestInput_InvalidInputIsToolErrorWithCause(t *testing.T) {
	notifier := &fakeNotifier{}
	h, err := mcpserver.NewHandler(testToken, &validatingRenderer{}, mcpserver.NewInputs(notifier))
	if err != nil {
		t.Fatalf("NewHandler() error = %v", err)
	}
	cs := connectHandler(t, h)

	tests := []struct {
		name  string
		args  map[string]any
		cause string
	}{
		{
			name:  "zero timeout",
			args:  map[string]any{"surface_id": "f", "payload": []any{}, "timeout_seconds": 0},
			cause: "timeout_seconds",
		},
		{
			name:  "null page",
			args:  map[string]any{"surface_id": "f", "payload": []any{}, "page": nil, "timeout_seconds": 1},
			cause: "page",
		},
		{
			name:  "negative timeout",
			args:  map[string]any{"surface_id": "f", "payload": []any{}, "timeout_seconds": -5},
			cause: "timeout_seconds",
		},
		{
			name:  "timeout above limit",
			args:  map[string]any{"surface_id": "f", "payload": []any{}, "timeout_seconds": 3301},
			cause: "timeout_seconds",
		},
		{
			name:  "timeout that overflows a duration",
			args:  map[string]any{"surface_id": "f", "payload": []any{}, "timeout_seconds": 9223372037},
			cause: "timeout_seconds",
		},
		{
			name:  "missing surface_id",
			args:  map[string]any{"payload": []any{}},
			cause: "surface_id",
		},
		{
			name:  "object payload",
			args:  map[string]any{"surface_id": "f", "payload": map[string]any{}},
			cause: "payload",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: "request_input", Arguments: tc.args})
			if err != nil {
				t.Fatalf("CallTool() error = %v", err)
			}
			if !res.IsError {
				t.Fatal("CallTool() IsError = false, want true")
			}
			if text := textOf(res); !strings.Contains(text, tc.cause) {
				t.Errorf("error text = %q, want it to contain %q", text, tc.cause)
			}
		})
	}
	if c := notifier.closed(); len(c) != 0 {
		t.Errorf("notified = %+v, want nothing for rejected requests", c)
	}
}

func TestHandler_RequestInput_EmptySubmitKeepsValuesKey(t *testing.T) {
	env := newInputEnv(t)
	done, rev := env.startRequest(t, context.Background(), formArgs("confirm"))

	if err := env.inputs.Submit("confirm", rev, nil); err != nil {
		t.Fatalf("Submit() error = %v", err)
	}

	out := <-done
	if out.err != nil || out.res.IsError {
		t.Fatalf("CallTool() err = %v, res = %v", out.err, out.res)
	}
	raw, _ := json.Marshal(out.res.StructuredContent)
	var got map[string]json.RawMessage
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatalf("structured content %s: %v", raw, err)
	}
	if v, ok := got["values"]; !ok || string(v) != "{}" {
		t.Errorf("structured content = %s, want values {} on submitted", raw)
	}
}

// gatedRenderer holds the first Render call until gate closes, after the
// revision is assigned. It lets a test make the older request register last.
type gatedRenderer struct {
	fakeRenderer
	gate  chan struct{}
	calls atomic.Int32
}

func (g *gatedRenderer) Render(s surface.Surface) (surface.Surface, surface.Status, error) {
	stored, status, err := g.fakeRenderer.Render(s)
	if g.calls.Add(1) == 1 {
		<-g.gate
	}
	return stored, status, err
}

func TestHandler_RequestInput_OlderRequestRegisteredLateDoesNotReplaceNewer(t *testing.T) {
	renderer := &gatedRenderer{gate: make(chan struct{})}
	inputs := mcpserver.NewInputs(&fakeNotifier{})
	h, err := mcpserver.NewHandler(testToken, renderer, inputs)
	if err != nil {
		t.Fatalf("NewHandler() error = %v", err)
	}
	env := &inputEnv{renderer: &renderer.fakeRenderer, inputs: inputs, cs: connectHandler(t, h)}
	t.Cleanup(inputs.CancelAll)

	older, _ := env.startRequest(t, context.Background(), formArgs("deploy"))
	newer, newRev := env.startRequest(t, context.Background(), formArgs("deploy"))
	time.Sleep(50 * time.Millisecond) // let the newer request register first
	close(renderer.gate)

	if got := waitResult(t, older); got.Status != "cancelled" {
		t.Errorf("older result = %+v, want cancelled", got)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		err := env.inputs.Submit("deploy", newRev, map[string]any{"env": "new"})
		if err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("Submit(newer revision) error = %v", err)
		}
		time.Sleep(5 * time.Millisecond)
	}
	if got := waitResult(t, newer); got.Status != "submitted" || got.Values["env"] != "new" {
		t.Errorf("newer result = %+v, want submitted env=new", got)
	}
}

func TestInputs_CancelAll_EndsLaterRequestsAtOnce(t *testing.T) {
	env := newInputEnv(t)
	env.inputs.CancelAll()

	done := make(chan callOutcome, 1)
	go func() {
		res, err := env.cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "request_input", Arguments: formArgs("late")})
		done <- callOutcome{res: res, err: err}
	}()

	if got := waitResult(t, done); got.Status != "cancelled" {
		t.Errorf("result after CancelAll = %+v, want cancelled", got)
	}
	if err := env.inputs.Submit("late", 1, nil); !errors.Is(err, mcpserver.ErrNoPendingInput) {
		t.Errorf("Submit() after CancelAll error = %v, want ErrNoPendingInput", err)
	}
}
