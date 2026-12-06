package pirpc_test

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tae2089/metamong/internal/pirpc"
)

// TestHelperPiProcess acts as a fake `pi --mode rpc` subprocess when invoked
// with GO_WANT_HELPER_PROCESS=1.
func TestHelperPiProcess(_ *testing.T) {
	if os.Getenv("GO_WANT_HELPER_PROCESS") != "1" {
		return
	}
	mode := os.Getenv("HELPER_MODE")
	reader := bufio.NewReader(os.Stdin)
	writeLine := func(v any) {
		b, err := json.Marshal(v)
		if err != nil {
			return
		}
		_, _ = os.Stdout.Write(append(b, '\n'))
	}

	if mode == "ui_dialog" {
		// Emit an extension_ui_request immediately and echo the received response as a custom event.
		writeLine(map[string]any{
			"type":    "extension_ui_request",
			"id":      "ui-1",
			"method":  "select",
			"title":   "Allow bash?",
			"options": []string{"Allow", "Deny"},
		})
	}

	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 {
			trimmed := strings.TrimRight(string(line), "\r\n")
			if trimmed == "" {
				continue
			}
			var raw map[string]any
			if jerr := json.Unmarshal([]byte(trimmed), &raw); jerr != nil {
				writeLine(map[string]any{
					"type":    "response",
					"command": "parse",
					"success": false,
					"error":   jerr.Error(),
				})
				continue
			}

			typ, _ := raw["type"].(string)
			id, _ := raw["id"].(string)

			switch typ {
			case "extension_ui_response":
				writeLine(map[string]any{
					"type":     "ui_ack",
					"id":       raw["id"],
					"value":    raw["value"],
					"canceled": raw["cancelled"],
				})
			case "get_state":
				writeLine(map[string]any{
					"id":      id,
					"type":    "response",
					"command": "get_state",
					"success": true,
					"data": map[string]any{
						"sessionId":     "sess-123",
						"sessionFile":   "/tmp/sess-123.jsonl",
						"thinkingLevel": "medium",
						"isStreaming":   false,
						"model": map[string]any{
							"provider":      "anthropic",
							"id":            "claude-sonnet-4",
							"name":          "Claude Sonnet 4",
							"contextWindow": 200000,
						},
					},
				})
			case "prompt":
				msg, _ := raw["message"].(string)
				writeLine(map[string]any{
					"id":      id,
					"type":    "response",
					"command": "prompt",
					"success": true,
					"data":    map[string]any{"disposition": "started"},
				})
				writeLine(map[string]any{"type": "agent_start"})
				// Include Unicode line/paragraph separators U+2028 / U+2029 and a large payload (> 64KiB).
				delta := "echo:" + msg + "\u2028\u2029" + strings.Repeat("x", 70_000)
				writeLine(map[string]any{
					"type": "message_update",
					"assistantMessageEvent": map[string]any{
						"type":         "text_delta",
						"contentIndex": 0,
						"delta":        delta,
					},
				})
				writeLine(map[string]any{"type": "agent_settled", "aborted": false})
			case "set_model":
				writeLine(map[string]any{
					"id":      id,
					"type":    "response",
					"command": "set_model",
					"success": false,
					"error":   "Model not found",
				})
			case "hang":
				// Never reply so caller can test cancellation/close.
			default:
				writeLine(map[string]any{
					"id":      id,
					"type":    "response",
					"command": typ,
					"success": true,
					"data":    map[string]any{},
				})
			}
		}
		if err != nil {
			break
		}
	}
	//nolint:revive // helper subprocess exits cleanly without printing test harness footer
	os.Exit(0)
}

func helperCmd(mode string) *exec.Cmd {
	cmd := exec.CommandContext(context.Background(), os.Args[0], "-test.run=TestHelperPiProcess", "--")
	cmd.Env = append(os.Environ(), "GO_WANT_HELPER_PROCESS=1", "HELPER_MODE="+mode)
	return cmd
}

type recordHandler struct {
	mu      sync.Mutex
	events  []pirpc.Event
	uiReqs  []pirpc.ExtensionUIRequest
	exited  chan error
	eventCh chan pirpc.Event
	uiCh    chan pirpc.ExtensionUIRequest
}

func newRecordHandler() *recordHandler {
	return &recordHandler{
		exited:  make(chan error, 1),
		eventCh: make(chan pirpc.Event, 32),
		uiCh:    make(chan pirpc.ExtensionUIRequest, 8),
	}
}

func (h *recordHandler) OnEvent(ev pirpc.Event) {
	h.mu.Lock()
	h.events = append(h.events, ev)
	h.mu.Unlock()
	select {
	case h.eventCh <- ev:
	default:
	}
}

func (h *recordHandler) OnExtensionUI(req pirpc.ExtensionUIRequest) {
	h.mu.Lock()
	h.uiReqs = append(h.uiReqs, req)
	h.mu.Unlock()
	select {
	case h.uiCh <- req:
	default:
	}
}

func (h *recordHandler) OnExit(err error) {
	select {
	case h.exited <- err:
	default:
	}
}

func TestClient_GetStateAndErrorResponse(t *testing.T) {
	h := newRecordHandler()
	c, err := pirpc.Start(context.Background(), helperCmd(""), h)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer func() { _ = c.Close() }()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	st, err := c.GetState(ctx)
	if err != nil {
		t.Fatalf("GetState: %v", err)
	}
	if st.SessionID != "sess-123" || st.Model == nil || st.Model.ID != "claude-sonnet-4" {
		t.Fatalf("unexpected state: %+v", st)
	}

	_, err = c.SetModel(ctx, "anthropic", "missing")
	if err == nil || !strings.Contains(err.Error(), "Model not found") {
		t.Fatalf("SetModel error = %v, want Model not found", err)
	}
}

func TestClient_PromptStreamsLargeLinesAndUnicodeSeparators(t *testing.T) {
	h := newRecordHandler()
	c, err := pirpc.Start(context.Background(), helperCmd(""), h)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer func() { _ = c.Close() }()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	disp, err := c.Prompt(ctx, "hello", nil, "")
	if err != nil {
		t.Fatalf("Prompt: %v", err)
	}
	if disp != "started" {
		t.Fatalf("disposition = %q, want started", disp)
	}

	var gotDelta string
	settled := false
	deadline := time.After(5 * time.Second)
	for !settled {
		select {
		case ev := <-h.eventCh:
			switch ev.Type {
			case "message_update":
				var body struct {
					AssistantMessageEvent struct {
						Type  string `json:"type"`
						Delta string `json:"delta"`
					} `json:"assistantMessageEvent"`
				}
				if err := json.Unmarshal(ev.Raw, &body); err != nil {
					t.Fatalf("unmarshal message_update: %v", err)
				}
				gotDelta = body.AssistantMessageEvent.Delta
			case "agent_settled":
				settled = true
			}
		case <-deadline:
			t.Fatal("timed out waiting for agent_settled")
		}
	}
	if !strings.Contains(gotDelta, "echo:hello\u2028\u2029") || len(gotDelta) < 70_000 {
		t.Fatalf("unexpected delta length=%d", len(gotDelta))
	}
}

func TestClient_ExtensionUIRoundTrip(t *testing.T) {
	h := newRecordHandler()
	c, err := pirpc.Start(context.Background(), helperCmd("ui_dialog"), h)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer func() { _ = c.Close() }()

	select {
	case req := <-h.uiCh:
		if req.ID != "ui-1" || req.Method != "select" || req.Title != "Allow bash?" {
			t.Fatalf("unexpected ui request: %+v", req)
		}
		if err := c.SendExtensionUIResponse(pirpc.ExtensionUIResponse{
			ID:    req.ID,
			Value: "Allow",
		}); err != nil {
			t.Fatalf("SendExtensionUIResponse: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for extension_ui_request")
	}

	select {
	case ev := <-h.eventCh:
		if ev.Type != "ui_ack" || !strings.Contains(string(ev.Raw), `"Allow"`) {
			t.Fatalf("unexpected ack event: %s", string(ev.Raw))
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for ui_ack")
	}
}

func TestClient_CloseWakesPendingCallsAndExitsGracefully(t *testing.T) {
	h := newRecordHandler()
	c, err := pirpc.Start(context.Background(), helperCmd(""), h)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}

	errCh := make(chan error, 1)
	go func() {
		_, err := c.Call(context.Background(), map[string]any{"type": "hang"})
		errCh <- err
	}()
	time.Sleep(50 * time.Millisecond)

	if err := c.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	select {
	case err := <-errCh:
		if !errors.Is(err, pirpc.ErrClosed) {
			t.Fatalf("pending Call error = %v, want ErrClosed", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("pending Call did not wake on Close")
	}

	select {
	case err := <-h.exited:
		if err != nil {
			t.Fatalf("OnExit error = %v, want nil for clean stdin EOF", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("OnExit was not called")
	}

	// Ensure second Close is idempotent.
	if err := c.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
	_ = fmt.Sprint()
}
