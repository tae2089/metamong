package desktop_test

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tae2089/metamong/internal/canvas"
	"github.com/tae2089/metamong/internal/desktop"
	"github.com/tae2089/metamong/internal/pisession"
	"github.com/tae2089/metamong/internal/sessionstore"
	"github.com/tae2089/metamong/internal/surface"
)

func TestHelperDesktopPi(_ *testing.T) {
	if os.Getenv("GO_WANT_DESKTOP_PI") != "1" {
		return
	}
	reader := bufio.NewReader(os.Stdin)
	writeLine := func(v any) {
		b, _ := json.Marshal(v)
		_, _ = os.Stdout.Write(append(b, '\n'))
	}
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 {
			trimmed := strings.TrimRight(string(line), "\r\n")
			if trimmed == "" {
				continue
			}
			var raw map[string]any
			if json.Unmarshal([]byte(trimmed), &raw) != nil {
				continue
			}
			typ, _ := raw["type"].(string)
			id, _ := raw["id"].(string)
			switch typ {
			case "get_state":
				writeLine(map[string]any{
					"id": id, "type": "response", "command": "get_state", "success": true,
					"data": map[string]any{
						"sessionId": "pi-s1", "sessionFile": "/tmp/pi-s1.jsonl",
						"thinkingLevel": "medium",
						"model": map[string]any{
							"provider": "anthropic", "id": "claude-sonnet-4", "name": "Claude Sonnet 4", "contextWindow": 200000,
						},
					},
				})
			case "get_available_models":
				writeLine(map[string]any{
					"id": id, "type": "response", "command": "get_available_models", "success": true,
					"data": map[string]any{
						"models": []map[string]any{
							{"provider": "anthropic", "id": "claude-sonnet-4", "name": "Claude Sonnet 4", "reasoning": true, "contextWindow": 200000},
							{"provider": "openai", "id": "gpt-5", "name": "GPT-5", "reasoning": true, "contextWindow": 256000},
						},
					},
				})
			case "set_model":
				writeLine(map[string]any{
					"id": id, "type": "response", "command": "set_model", "success": true,
					"data": map[string]any{
						"provider": raw["provider"], "id": raw["modelId"], "name": "GPT-5", "contextWindow": 256000,
					},
				})
			case "bash":
				cmdStr, _ := raw["command"].(string)
				writeLine(map[string]any{
					"id": id, "type": "response", "command": "bash", "success": true,
					"data": map[string]any{
						"output": "ran: " + cmdStr + "\n", "exitCode": 0, "cancelled": false, "truncated": false,
					},
				})
			case "prompt":
				msg, _ := raw["message"].(string)
				writeLine(map[string]any{
					"id": id, "type": "response", "command": "prompt", "success": true,
					"data": map[string]any{"disposition": "started"},
				})
				writeLine(map[string]any{"type": "agent_start"})
				writeLine(map[string]any{"type": "message_start", "message": map[string]any{"role": "user", "content": msg}})
				writeLine(map[string]any{"type": "message_start", "message": map[string]any{"role": "assistant", "content": []any{}}})
				if msg == "ask-perm" {
					writeLine(map[string]any{
						"type":    "extension_ui_request",
						"id":      "perm-1",
						"method":  "select",
						"title":   `{"kind":"metamong_permission","tool":"bash","detail":"ls -la"}`,
						"options": []string{"allow", "allow_session", "deny"},
					})
					continue
				}
				writeLine(map[string]any{
					"type": "message_update",
					"assistantMessageEvent": map[string]any{
						"type": "thinking_delta", "contentIndex": 0, "delta": "thinking...",
					},
				})
				writeLine(map[string]any{
					"type": "message_update",
					"assistantMessageEvent": map[string]any{
						"type": "text_delta", "contentIndex": 1, "delta": "Hello " + msg,
					},
				})
				writeLine(map[string]any{
					"type": "message_end",
					"message": map[string]any{
						"role": "assistant",
						"content": []map[string]any{
							{"type": "thinking", "thinking": "thinking..."},
							{"type": "text", "text": "Hello " + msg},
						},
					},
				})
				writeLine(map[string]any{"type": "agent_settled", "aborted": false})
			case "extension_ui_response":
				val, _ := raw["value"].(string)
				writeLine(map[string]any{
					"type": "message_end",
					"message": map[string]any{
						"role":    "assistant",
						"content": []map[string]any{{"type": "text", "text": "perm=" + val}},
					},
				})
				writeLine(map[string]any{"type": "agent_settled", "aborted": false})
			default:
				writeLine(map[string]any{
					"id": id, "type": "response", "command": typ, "success": true, "data": map[string]any{},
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

type testLauncher struct{}

func (testLauncher) Command(cfg pisession.LaunchConfig) (*exec.Cmd, error) {
	cmd := exec.CommandContext(context.Background(), os.Args[0], "-test.run=TestHelperDesktopPi", "--")
	cmd.Env = append(os.Environ(),
		"GO_WANT_DESKTOP_PI=1",
		"METAMONG_API_URL="+cfg.APIURL,
		"METAMONG_API_TOKEN="+cfg.APIToken,
		"METAMONG_PERMISSION_MODE="+cfg.PermissionMode,
	)
	return cmd, nil
}

type captureEmitter struct {
	mu     sync.Mutex
	events []emitted
	ch     chan emitted
}

type emitted struct {
	name string
	data any
}

func newCaptureEmitter() *captureEmitter {
	return &captureEmitter{ch: make(chan emitted, 64)}
}

func (e *captureEmitter) Emit(name string, data ...any) bool {
	var d any
	if len(data) > 0 {
		d = data[0]
	}
	ev := emitted{name: name, data: d}
	e.mu.Lock()
	e.events = append(e.events, ev)
	e.mu.Unlock()
	select {
	case e.ch <- ev:
	default:
	}
	return true
}

func TestController_StreamChatModelSwitchAndPermissions(t *testing.T) {
	em := newCaptureEmitter()
	dir := t.TempDir()
	ctrl := desktop.NewController(desktop.Config{
		Launcher:   testLauncher{},
		Emitter:    em,
		Dir:        dir,
		SessionDir: t.TempDir(),
	})
	defer func() { _ = ctrl.Close(context.Background()) }()

	svc := ctrl.Sessions()
	sid, err := svc.New()
	if err != nil {
		t.Fatalf("New: %v", err)
	}

	// Send a message and verify streamed assistant reply + title update.
	if err := svc.Send(sid, "world"); err != nil {
		t.Fatalf("Send: %v", err)
	}
	waitFor(t, 5*time.Second, func() bool {
		msgs, err := svc.Messages(sid)
		return err == nil && len(msgs) == 2 && msgs[1].Text == "Hello world" && !msgs[1].Streaming
	})

	msgs, _ := svc.Messages(sid)
	if msgs[1].Thinking != "thinking..." {
		t.Fatalf("Thinking = %q, want thinking...", msgs[1].Thinking)
	}

	// AvailableModels & ChangeModel
	models, err := svc.AvailableModels(sid)
	if err != nil || len(models) != 2 {
		t.Fatalf("AvailableModels = %v, err = %v", models, err)
	}
	if err := svc.ChangeModel(sid, "openai", "gpt-5", "high"); err != nil {
		t.Fatalf("ChangeModel: %v", err)
	}
	list := svc.List()
	if len(list) != 1 || list[0].ModelID != "gpt-5" || list[0].ThinkingLevel != "high" {
		t.Fatalf("List after ChangeModel = %+v", list)
	}
}

func TestController_PermissionRoundTrip(t *testing.T) {
	ctrl := desktop.NewController(desktop.Config{
		Launcher:   testLauncher{},
		Emitter:    newCaptureEmitter(),
		Dir:        t.TempDir(),
		SessionDir: t.TempDir(),
	})
	defer func() { _ = ctrl.Close(context.Background()) }()

	svc := ctrl.Sessions()
	sid, err := svc.New()
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if err := svc.Send(sid, "ask-perm"); err != nil {
		t.Fatalf("Send ask-perm: %v", err)
	}
	waitFor(t, 5*time.Second, func() bool {
		perms, _ := svc.Permissions(sid)
		return len(perms) == 1
	})
	perms, _ := svc.Permissions(sid)
	if perms[0].Tool != "bash" || perms[0].Detail != "ls -la" {
		t.Fatalf("unexpected permission: %+v", perms[0])
	}
	if err := svc.ResolvePermission(sid, perms[0].ID, "allow", ""); err != nil {
		t.Fatalf("ResolvePermission: %v", err)
	}
	waitFor(t, 5*time.Second, func() bool {
		msgs, _ := svc.Messages(sid)
		return len(msgs) >= 2 && msgs[len(msgs)-1].Text == "perm=allow"
	})
}

func TestController_RestoreAndCanvasDeleteUndo(t *testing.T) {
	storeDir, err := sessionstore.Open(t.TempDir())
	if err != nil {
		t.Fatalf("sessionstore.Open: %v", err)
	}
	ctrl := desktop.NewController(desktop.Config{
		Launcher: testLauncher{},
		Emitter:  newCaptureEmitter(),
		Dir:      t.TempDir(),
		Saver:    storeDir,
	})
	defer func() { _ = ctrl.Close(context.Background()) }()

	sid := "0123456789abcdef0123456789abcdef"
	rec := sessionstore.Record{
		SessionID: sid,
		Title:     "Saved Tab",
		Created:   time.Now().UTC(),
		Provider:  "anthropic",
		Model:     "claude-sonnet-4",
		Surfaces: []surface.Surface{
			{
				ID:       "chart1",
				Kind:     surface.KindVegaLite,
				Title:    "Sales",
				Revision: 1,
				Payload:  json.RawMessage(`{"mark":"bar","data":{"values":[{"x":1}]}}`),
			},
		},
	}
	if err := ctrl.Restore([]sessionstore.Record{rec}); err != nil {
		t.Fatalf("Restore: %v", err)
	}

	st, err := ctrl.Store(sid)
	if err != nil {
		t.Fatalf("Store: %v", err)
	}
	cards := st.List()
	if len(cards) != 1 {
		t.Fatalf("restored cards = %d, want 1", len(cards))
	}

	svc := ctrl.Sessions()
	if err := svc.DeleteCanvasCard(sid, desktop.SurfaceRef{ID: cards[0].ID, Revision: cards[0].Revision}); err != nil {
		t.Fatalf("DeleteCanvasCard: %v", err)
	}
	if len(st.List()) != 0 {
		t.Fatalf("expected 0 cards after delete")
	}

	restored, err := svc.UndoCanvasDelete(sid)
	if err != nil || len(restored) != 1 {
		t.Fatalf("UndoCanvasDelete = %v, err = %v", restored, err)
	}
}

func TestRestoreLoadsHistoryAndSendAutoReopensExitedSession(t *testing.T) {
	dir := t.TempDir()
	sessionPath := filepath.Join(dir, "pi-s1.jsonl")
	lines := []string{
		`{"type":"session","version":3,"id":"pi-s1","timestamp":"2026-01-01T00:00:00Z","cwd":"/tmp"}`,
		`{"type":"message","id":"m1","parentId":null,"message":{"role":"user","content":"First question"}}`,
		`{"type":"message","id":"m2","parentId":"m1","message":{"role":"assistant","content":[{"type":"text","text":"Old branch answer"}]}}`,
		`{"type":"message","id":"m3","parentId":"m1","message":{"role":"assistant","content":[{"type":"text","text":"Active branch answer"}]}}`,
	}
	if err := os.WriteFile(sessionPath, []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
		t.Fatalf("write session file: %v", err)
	}

	ctrl := desktop.NewController(desktop.Config{
		Launcher: testLauncher{},
		Emitter:  newCaptureEmitter(),
		Dir:      dir,
	})
	defer func() { _ = ctrl.Close(context.Background()) }()

	sid := "0123456789abcdef0123456789abcdef"
	if err := ctrl.Restore([]sessionstore.Record{{
		SessionID:   sid,
		Title:       "Saved Chat",
		Created:     time.Now().UTC(),
		SessionFile: sessionPath,
	}}); err != nil {
		t.Fatalf("Restore: %v", err)
	}

	svc := ctrl.Sessions()

	// 1) History is visible immediately even while session is exited.
	msgs, err := svc.Messages(sid)
	if err != nil {
		t.Fatalf("Messages: %v", err)
	}
	if len(msgs) != 2 {
		t.Fatalf("restored messages = %d, want 2: %+v", len(msgs), msgs)
	}
	if msgs[0].Role != "user" || msgs[0].Text != "First question" {
		t.Fatalf("msg[0] = %+v, want user 'First question'", msgs[0])
	}
	if msgs[1].Role != "assistant" || msgs[1].Text != "Active branch answer" {
		t.Fatalf("msg[1] = %+v, want assistant 'Active branch answer'", msgs[1])
	}

	// 2) Send on an exited session automatically reopens Pi and delivers the prompt.
	if err := svc.Send(sid, "Continue"); err != nil {
		t.Fatalf("Send on exited session: %v", err)
	}
	waitFor(t, 5*time.Second, func() bool {
		got, err := svc.Messages(sid)
		if err != nil {
			return false
		}
		for _, m := range got {
			if m.Role == "assistant" && m.Text == "Hello Continue" && !m.Streaming {
				return true
			}
		}
		return false
	})
}

func TestSessionService_RunBash(t *testing.T) {
	ctrl := desktop.NewController(desktop.Config{
		Launcher: testLauncher{},
		Emitter:  newCaptureEmitter(),
		Dir:      t.TempDir(),
	})
	defer func() { _ = ctrl.Close(context.Background()) }()

	svc := ctrl.Sessions()
	sid, err := svc.New()
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	res, err := svc.RunBash(sid, "echo hi")
	if err != nil {
		t.Fatalf("RunBash: %v", err)
	}
	if res.ExitCode != 0 || !strings.Contains(res.Output, "ran: echo hi") {
		t.Fatalf("RunBash result = %+v", res)
	}
	msgs, err := svc.Messages(sid)
	if err != nil || len(msgs) != 2 {
		t.Fatalf("Messages = %+v, err = %v", msgs, err)
	}
	if msgs[0].Text != "! echo hi" || !strings.Contains(msgs[1].Text, "ran: echo hi") {
		t.Fatalf("unexpected bash timeline messages: %+v", msgs)
	}
}

func TestSessionService_UpdateSurfacePayload(t *testing.T) {
	storeDir, err := sessionstore.Open(t.TempDir())
	if err != nil {
		t.Fatalf("sessionstore.Open: %v", err)
	}
	ctrl := desktop.NewController(desktop.Config{
		Launcher: testLauncher{},
		Emitter:  newCaptureEmitter(),
		Dir:      t.TempDir(),
		Saver:    storeDir,
	})
	defer func() { _ = ctrl.Close(context.Background()) }()

	sid := "0123456789abcdef0123456789abcdef"
	rec := sessionstore.Record{
		SessionID: sid,
		Title:     "Editable Tab",
		Created:   time.Now().UTC(),
		Provider:  "anthropic",
		Model:     "claude-sonnet-4",
		Surfaces: []surface.Surface{
			{
				ID:       "chk1",
				Kind:     surface.KindChecklist,
				Title:    "Tasks",
				Revision: 1,
				Payload:  json.RawMessage(`{"items":[{"id":"1","text":"Write","done":false}]}`),
			},
			{
				ID:       "chart1",
				Kind:     surface.KindVegaLite,
				Title:    "Chart",
				Revision: 2,
				Payload:  json.RawMessage(`{"mark":"bar"}`),
			},
		},
	}
	if err := ctrl.Restore([]sessionstore.Record{rec}); err != nil {
		t.Fatalf("Restore: %v", err)
	}

	svc := ctrl.Sessions()

	newPayload := json.RawMessage(`{"items":[{"id":"1","text":"Write","done":true}]}`)
	updated, err := svc.UpdateSurfacePayload(sid, "chk1", newPayload)
	if err != nil {
		t.Fatalf("UpdateSurfacePayload(checklist) error = %v", err)
	}
	if updated.Revision != 3 {
		t.Errorf("updated.Revision = %d, want 3", updated.Revision)
	}
	if string(updated.Payload) != string(newPayload) {
		t.Errorf("updated.Payload = %s, want %s", updated.Payload, newPayload)
	}

	// Verify persisted to sessionstore.
	loaded, err := storeDir.Load()
	if err != nil {
		t.Fatalf("storeDir.Load: %v", err)
	}
	if len(loaded) != 1 || len(loaded[0].Surfaces) != 2 {
		t.Fatalf("loaded records = %+v", loaded)
	}
	var persisted *surface.Surface
	for i := range loaded[0].Surfaces {
		if loaded[0].Surfaces[i].ID == "chk1" {
			persisted = &loaded[0].Surfaces[i]
			break
		}
	}
	if persisted == nil || string(persisted.Payload) != string(newPayload) || persisted.Revision != 3 {
		t.Fatalf("persisted surface = %+v, want updated payload and revision 3", persisted)
	}
}

func TestSessionService_UpdateSurfacePayload_Errors(t *testing.T) {
	ctrl := desktop.NewController(desktop.Config{
		Launcher: testLauncher{},
		Emitter:  newCaptureEmitter(),
		Dir:      t.TempDir(),
	})
	defer func() { _ = ctrl.Close(context.Background()) }()

	sid := "0123456789abcdef0123456789abcdef"
	rec := sessionstore.Record{
		SessionID: sid,
		Title:     "Editable Tab",
		Created:   time.Now().UTC(),
		Provider:  "anthropic",
		Model:     "claude-sonnet-4",
		Surfaces: []surface.Surface{
			{
				ID:       "chk1",
				Kind:     surface.KindChecklist,
				Title:    "Tasks",
				Revision: 1,
				Payload:  json.RawMessage(`{"items":[]}`),
			},
			{
				ID:       "chart1",
				Kind:     surface.KindVegaLite,
				Title:    "Chart",
				Revision: 2,
				Payload:  json.RawMessage(`{"mark":"bar"}`),
			},
		},
	}
	if err := ctrl.Restore([]sessionstore.Record{rec}); err != nil {
		t.Fatalf("Restore: %v", err)
	}

	svc := ctrl.Sessions()
	oversized := make([]byte, (2<<20)+1)
	for i := range oversized {
		oversized[i] = 'a'
	}

	tests := []struct {
		name      string
		sessionID string
		surfaceID string
		payload   json.RawMessage
		wantErr   error
	}{
		{
			name:      "unknown session",
			sessionID: "unknown-session",
			surfaceID: "chk1",
			payload:   json.RawMessage(`{"items":[]}`),
			wantErr:   desktop.ErrUnknownSession,
		},
		{
			name:      "non-editable kind",
			sessionID: sid,
			surfaceID: "chart1",
			payload:   json.RawMessage(`{"mark":"line"}`),
			wantErr:   surface.ErrInvalidSurface,
		},
		{
			name:      "oversized payload",
			sessionID: sid,
			surfaceID: "chk1",
			payload:   oversized,
			wantErr:   surface.ErrInvalidSurface,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := svc.UpdateSurfacePayload(tt.sessionID, tt.surfaceID, tt.payload); !errors.Is(err, tt.wantErr) {
				t.Errorf("UpdateSurfacePayload() error = %v, want %v", err, tt.wantErr)
			}
		})
	}
}

func TestSessionService_UpsertAndRestoreCanvasSnapshot(t *testing.T) {
	storeDir, err := sessionstore.Open(t.TempDir())
	if err != nil {
		t.Fatalf("sessionstore.Open: %v", err)
	}
	em := newCaptureEmitter()
	ctrl := desktop.NewController(desktop.Config{
		Launcher: testLauncher{},
		Emitter:  em,
		Dir:      t.TempDir(),
		Saver:    storeDir,
	})
	defer func() { _ = ctrl.Close(context.Background()) }()

	sid := "0123456789abcdef0123456789abcdef"
	if err := ctrl.Restore([]sessionstore.Record{{
		SessionID: sid,
		Title:     "Snapshot Session",
		Created:   time.Now().UTC(),
		Surfaces: []surface.Surface{
			{
				ID:       "mod-existing",
				Kind:     surface.KindCustomMod,
				Title:    "Existing Mod",
				Revision: 1,
				Payload:  json.RawMessage(`{"html":"<div>ok</div>"}`),
			},
		},
	}}); err != nil {
		t.Fatalf("Restore: %v", err)
	}
	st := seedWaitingForm(t, ctrl, sid)
	svc := ctrl.Sessions()

	note, err := svc.UpsertCanvasSurface(sid, desktop.UserSurfaceInput{
		ID:      "note-1",
		Kind:    surface.KindMarkdown,
		Title:   "Quick Note",
		Payload: json.RawMessage(`{"content":"Hello"}`),
	})
	if err != nil || note.ID != "note-1" || note.Revision == 0 {
		t.Fatalf("UpsertCanvasSurface() got = %+v, err = %v", note, err)
	}
	if got := countSurfaceEvents(em); got != 1 {
		t.Errorf("surface:changed events after Upsert = %d, want 1", got)
	}
	if savedRecs, err := storeDir.Load(); err != nil || len(savedRecs) != 1 || len(savedRecs[0].Surfaces) != 3 {
		t.Fatalf("persisted surfaces = %+v, err = %v", savedRecs, err)
	}

	assertUserSurfaceRejections(t, svc, sid)

	restored, err := svc.RestoreCanvasSnapshot(sid, []desktop.UserSurfaceInput{
		{
			ID:      "snap-1",
			Kind:    surface.KindChecklist,
			Title:   "Tasks",
			Payload: json.RawMessage(`{"items":[{"id":"1","text":"Review","done":false}]}`),
		},
		{
			ID:      "snap-2",
			Kind:    surface.KindKPI,
			Title:   "Users",
			Payload: json.RawMessage(`{"items":[{"label":"Users","value":"42"}]}`),
		},
	})
	if err != nil || len(restored) != 2 {
		t.Fatalf("RestoreCanvasSnapshot() got = %d, err = %v", len(restored), err)
	}
	if got := len(st.List()); got != 5 {
		t.Fatalf("Store.List() len = %d, want 5", got)
	}

	rawErr := desktop.MarshalError(fmt.Errorf("bad: %w", surface.ErrInvalidSurface))
	if !strings.Contains(string(rawErr), `"invalid_surface"`) {
		t.Errorf("MarshalError(ErrInvalidSurface) = %s, want invalid_surface code", rawErr)
	}
}

func seedWaitingForm(t *testing.T, ctrl *desktop.Controller, sid string) *surface.Store {
	t.Helper()
	st, err := ctrl.Store(sid)
	if err != nil {
		t.Fatalf("Store: %v", err)
	}
	if _, _, err := st.Upsert(surface.Surface{
		ID:      "waiting-form",
		Kind:    surface.KindA2UI,
		Title:   "Pending Form",
		Input:   surface.InputWaiting,
		Payload: json.RawMessage(`[{"surfaceUpdate":{"surfaceId":"waiting-form","components":[]}}]`),
	}); err != nil {
		t.Fatalf("seed waiting form: %v", err)
	}
	return st
}

func countSurfaceEvents(em *captureEmitter) int {
	em.mu.Lock()
	defer em.mu.Unlock()
	n := 0
	for _, ev := range em.events {
		if ev.name == canvas.EventSurfaceChanged {
			n++
		}
	}
	return n
}

func assertUserSurfaceRejections(t *testing.T, svc *desktop.SessionService, sid string) {
	t.Helper()
	oversized := json.RawMessage(`{"content":"` + strings.Repeat("a", 2<<20) + `"}`)
	badInputs := []struct {
		name      string
		sessionID string
		input     desktop.UserSurfaceInput
		wantErr   error
	}{
		{
			name:      "unknown session",
			sessionID: "missing",
			input: desktop.UserSurfaceInput{
				ID:      "n1",
				Kind:    surface.KindMarkdown,
				Payload: json.RawMessage(`{"content":"x"}`),
			},
			wantErr: desktop.ErrUnknownSession,
		},
		{
			name:      "custom-mod rejected",
			sessionID: sid,
			input: desktop.UserSurfaceInput{
				ID:      "bad-mod",
				Kind:    surface.KindCustomMod,
				Payload: json.RawMessage(`{}`),
			},
			wantErr: surface.ErrInvalidSurface,
		},
		{
			name:      "overwrite waiting form rejected",
			sessionID: sid,
			input: desktop.UserSurfaceInput{
				ID:      "waiting-form",
				Kind:    surface.KindMarkdown,
				Payload: json.RawMessage(`{"content":"hijack"}`),
			},
			wantErr: surface.ErrInvalidSurface,
		},
		{
			name:      "overwrite custom-mod rejected",
			sessionID: sid,
			input: desktop.UserSurfaceInput{
				ID:      "mod-existing",
				Kind:    surface.KindMarkdown,
				Payload: json.RawMessage(`{"content":"hijack"}`),
			},
			wantErr: surface.ErrInvalidSurface,
		},
		{
			name:      "a2ui declaring metamong_api rejected",
			sessionID: sid,
			input: desktop.UserSurfaceInput{
				ID:      "evil-a2ui",
				Kind:    surface.KindA2UI,
				Payload: json.RawMessage(`[{"surfaceUpdate":{"surfaceId":"evil-a2ui","components":[{"id":"b","action":{"name":"metamong_api"}}]}}]`),
			},
			wantErr: surface.ErrInvalidSurface,
		},
		{
			name:      "payload over 2MiB rejected",
			sessionID: sid,
			input: desktop.UserSurfaceInput{
				ID:      "too-big",
				Kind:    surface.KindMarkdown,
				Payload: oversized,
			},
			wantErr: surface.ErrInvalidSurface,
		},
	}
	for _, tt := range badInputs {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := svc.UpsertCanvasSurface(tt.sessionID, tt.input); !errors.Is(err, tt.wantErr) {
				t.Errorf("UpsertCanvasSurface() error = %v, want %v", err, tt.wantErr)
			}
		})
	}

	if _, err := svc.RestoreCanvasSnapshot(sid, nil); !errors.Is(err, surface.ErrInvalidSurface) {
		t.Errorf("empty snapshot error = %v, want ErrInvalidSurface", err)
	}
	if _, err := svc.RestoreCanvasSnapshot("missing", []desktop.UserSurfaceInput{{
		ID:      "x",
		Kind:    surface.KindMarkdown,
		Payload: json.RawMessage(`{"content":"x"}`),
	}}); !errors.Is(err, desktop.ErrUnknownSession) {
		t.Errorf("unknown session snapshot error = %v, want ErrUnknownSession", err)
	}
	tooMany := make([]desktop.UserSurfaceInput, 101)
	for i := range tooMany {
		tooMany[i] = desktop.UserSurfaceInput{
			ID:      fmt.Sprintf("m-%d", i),
			Kind:    surface.KindMarkdown,
			Payload: json.RawMessage(`{"content":"x"}`),
		}
	}
	if _, err := svc.RestoreCanvasSnapshot(sid, tooMany); !errors.Is(err, surface.ErrInvalidSurface) {
		t.Errorf("oversized snapshot count error = %v, want ErrInvalidSurface", err)
	}
}

func waitFor(t *testing.T, timeout time.Duration, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("condition not met before timeout")
}
