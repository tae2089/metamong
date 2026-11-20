package desktop_test

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/doodlincorp/metamong/internal/canvas"
	"github.com/doodlincorp/metamong/internal/desktop"
	"github.com/doodlincorp/metamong/internal/mcpserver"
	"github.com/doodlincorp/metamong/internal/session"
	"github.com/doodlincorp/metamong/internal/sessionstore"
	"github.com/doodlincorp/metamong/internal/surface"
)

const (
	savedA = "0123456789abcdef0123456789abcdef"
	savedB = "fedcba9876543210fedcba9876543210"
)

// newSavedEnv is newEnv with a session directory. A second env on the same
// directory acts as the app started again.
func newSavedEnv(t *testing.T, script string, dir *sessionstore.Dir) *env {
	t.Helper()
	e := &env{dir: t.TempDir(), emit: newEmitter(), launcher: &launcher{script: script}}
	e.ctrl = desktop.NewController(desktop.Config{Launcher: e.launcher, Emitter: e.emit, Dir: e.dir, Saver: dir})
	t.Cleanup(func() {
		if err := e.ctrl.Close(closeCtx(t)); err != nil {
			t.Errorf("Close() error = %v", err)
		}
	})
	return e
}

func openSessions(t *testing.T) *sessionstore.Dir {
	t.Helper()
	d, err := sessionstore.Open(filepath.Join(t.TempDir(), "sessions"))
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	return d
}

func load(t *testing.T, d *sessionstore.Dir) []sessionstore.Record {
	t.Helper()
	records, err := d.Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	return records
}

// waitSaved waits until the file of id satisfies match.
func waitSaved(t *testing.T, d *sessionstore.Dir, id, what string, match func(sessionstore.Record) bool) sessionstore.Record {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		for _, r := range load(t, d) {
			if r.SessionID == id && match(r) {
				return r
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("session %s never saved %s; saved %+v", id, what, load(t, d))
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func renderChart(t *testing.T, cs *mcp.ClientSession, mark string) {
	t.Helper()
	res, err := cs.CallTool(t.Context(), &mcp.CallToolParams{Name: "render_ui", Arguments: map[string]any{
		"surface_id": "chart", "kind": "vega-lite", "payload": map[string]any{"mark": mark},
	}})
	if err != nil || res.IsError {
		t.Fatalf("render_ui = %+v, %v", res, err)
	}
}

func TestSave_NewSessionIsSaved(t *testing.T) {
	d := openSessions(t)
	e := newSavedEnv(t, "exec cat", d)

	id := e.newSession(t)

	records := load(t, d)
	if len(records) != 1 || records[0].SessionID != id || records[0].Title != "" {
		t.Fatalf("saved = %+v, want %s with the default title", records, id)
	}
	if records[0].Created.IsZero() || len(records[0].Surfaces) != 0 {
		t.Errorf("saved = %+v, want a created time and no surfaces", records[0])
	}
}

func TestSave_RenderTitleAndTranscriptAreSaved(t *testing.T) {
	projects := claudeConfigDir(t)
	d := openSessions(t)
	e := newSavedEnv(t, "exec cat", d)
	id := e.newSession(t)
	cs := connect(t, e.launcher.last(t))

	renderChart(t, cs, "bar")
	renderChart(t, cs, "line")
	path := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000003.jsonl")
	writeTranscript(t, path, userLine("u1", "show sales"))
	e.postPromptHook(t, path)

	r := waitSaved(t, d, id, "title and transcript", func(r sessionstore.Record) bool {
		return r.Title == "show sales" && r.Transcript == path
	})
	if len(r.Surfaces) != 1 || r.Surfaces[0].ID != "chart" || string(r.Surfaces[0].Payload) != `{"mark":"line"}` {
		t.Errorf("saved surfaces = %+v, want the latest chart", r.Surfaces)
	}
}

func TestSave_DeletingCanvasItemsPreservesOtherPages(t *testing.T) {
	d := openSessions(t)
	e := newSavedEnv(t, "exec cat", d)
	id := e.newSession(t)
	cs := connect(t, e.launcher.last(t))
	renderChart(t, cs, "bar")
	for _, args := range []map[string]any{
		{"surface_id": "orders", "page": "Orders"},
		{"surface_id": "old_order", "page": "Orders"},
		{"surface_id": "detail", "display": "panel"},
	} {
		args["kind"] = "vega-lite"
		args["payload"] = map[string]any{"mark": "bar"}
		res, err := cs.CallTool(t.Context(), &mcp.CallToolParams{Name: "render_ui", Arguments: args})
		if err != nil || res.IsError {
			t.Fatalf("render_ui = %+v, %v", res, err)
		}
	}
	r := waitSaved(t, d, id, "four surfaces", func(r sessionstore.Record) bool {
		return len(r.Surfaces) == 4
	})
	orders, oldOrder, panel := r.Surfaces[1], r.Surfaces[2], r.Surfaces[3]
	if err := e.ctrl.Sessions().DeleteCanvasCard(id, surface.Reference{ID: oldOrder.ID, Revision: oldOrder.Revision}); err != nil {
		t.Fatal(err)
	}
	r = waitSaved(t, d, id, "card deleted", func(r sessionstore.Record) bool {
		return len(r.Surfaces) == 3
	})
	if r.Surfaces[1].ID != orders.ID || r.Surfaces[2].ID != panel.ID {
		t.Fatalf("remaining surfaces after card deletion = %s, %s", r.Surfaces[1].ID, r.Surfaces[2].ID)
	}
	if err := e.ctrl.Sessions().DeleteCanvasPage(id, "Orders", []surface.Reference{{ID: orders.ID, Revision: orders.Revision}}); err != nil {
		t.Fatal(err)
	}
	if err := e.ctrl.Sessions().DeleteCanvasPanel(id, surface.Reference{ID: panel.ID, Revision: panel.Revision}); err != nil {
		t.Fatal(err)
	}
	r = waitSaved(t, d, id, "only the basic page", func(r sessionstore.Record) bool {
		return len(r.Surfaces) == 1
	})
	if r.Surfaces[0].ID != "chart" {
		t.Fatalf("remaining surface = %s, want chart", r.Surfaces[0].ID)
	}
}

func TestSave_CloseDeletesButAppExitKeeps(t *testing.T) {
	d := openSessions(t)
	e := newSavedEnv(t, "exec cat", d)
	closed := e.newSession(t)
	kept := e.newSession(t)

	if err := e.ctrl.Sessions().Close(closed); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
	if err := e.ctrl.Close(closeCtx(t)); err != nil {
		t.Fatalf("Controller.Close() error = %v", err)
	}

	records := load(t, d)
	if len(records) != 1 || records[0].SessionID != kept {
		t.Errorf("saved = %+v, want only %s", records, kept)
	}
}

func TestSave_EndedFormIsSaved(t *testing.T) {
	d := openSessions(t)
	e := newSavedEnv(t, "exec cat", d)
	id := e.newSession(t)
	done := requestInput(t, connect(t, e.launcher.last(t)))
	form := e.emit.waitFor(t, "surface:changed", func(ev event) bool {
		return ev.name == canvas.EventSurfaceChanged
	}).data.(canvas.SurfaceChanged).Surface

	submit := desktop.FormSubmit{SessionID: id, SurfaceID: form.ID, Revision: form.Revision, Values: map[string]any{"env": "prod"}}
	deadline := time.Now().Add(time.Second)
	for {
		err := e.ctrl.Submit(submit)
		if err == nil {
			break
		}
		// Rendering publishes the surface before the request registers its waiter.
		if !errors.Is(err, mcpserver.ErrNoPendingInput) || time.Now().After(deadline) {
			t.Fatalf("Submit() error = %v", err)
		}
		time.Sleep(time.Millisecond)
	}
	inputResult(t, done)
	e.emit.waitFor(t, "input:closed", func(ev event) bool { return ev.name == desktop.EventInputClosed })

	waitSaved(t, d, id, "the form as submitted", func(r sessionstore.Record) bool {
		return len(r.Surfaces) == 1 && r.Surfaces[0].Input == surface.InputSubmitted
	})
}

func TestSave_CloseWhileRenderingLeavesNoFile(t *testing.T) {
	for range 5 {
		d := openSessions(t)
		e := newSavedEnv(t, "exec cat", d)
		id := e.newSession(t)
		cs := connect(t, e.launcher.last(t))

		stopped := make(chan struct{})
		go func() {
			defer close(stopped)
			for {
				res, err := cs.CallTool(t.Context(), &mcp.CallToolParams{Name: "render_ui", Arguments: map[string]any{
					"surface_id": "chart", "kind": "vega-lite", "payload": map[string]any{"mark": "bar"},
				}})
				if err != nil || res.IsError {
					return
				}
			}
		}()
		time.Sleep(20 * time.Millisecond)
		if err := e.ctrl.Sessions().Close(id); err != nil {
			t.Fatalf("Close() error = %v", err)
		}
		<-stopped

		if records := load(t, d); len(records) != 0 {
			t.Fatalf("saved = %+v after Close, want none", records)
		}
	}
}

func TestSave_FailedStartDeletes(t *testing.T) {
	d := openSessions(t)
	e := newSavedEnv(t, "exec cat", d)
	e.launcher.err = errors.New("no claude")

	if _, err := e.ctrl.Sessions().New(); err == nil {
		t.Fatal("New() error = nil, want the start failure")
	}

	if records := load(t, d); len(records) != 0 {
		t.Errorf("saved = %+v, want none", records)
	}
}

func savedRecord(id string, created time.Time, surfaces ...surface.Surface) sessionstore.Record {
	return sessionstore.Record{SessionID: id, Title: "saved " + id[:4], Created: created, Surfaces: surfaces}
}

func TestRestore_ComesBackExitedWithCanvas(t *testing.T) {
	now := time.Now()
	chart := surface.Surface{ID: "chart", Kind: surface.KindVegaLite, Payload: json.RawMessage(`{"mark":"bar"}`), Revision: 4}
	form := surface.Surface{ID: "form", Kind: surface.KindA2UI, Payload: json.RawMessage(`{}`), Revision: 5, Input: surface.InputWaiting}
	e := newSavedEnv(t, "exec cat", openSessions(t))

	err := e.ctrl.Restore([]sessionstore.Record{
		savedRecord(savedB, now.Add(time.Minute)),
		savedRecord(savedA, now, chart, form),
	})
	if err != nil {
		t.Fatalf("Restore() error = %v", err)
	}

	list := e.ctrl.Sessions().List()
	if len(list) != 2 || list[0].SessionID != savedB || list[1].SessionID != savedA {
		t.Fatalf("List() = %+v, want %s then %s in the given order", list, savedB, savedA)
	}
	for _, info := range list {
		if info.Status != session.StatusExited || info.Title != "saved "+info.SessionID[:4] || info.Warnings == nil || len(info.Warnings) != 0 {
			t.Errorf("restored %+v, want exited, the saved title, and no warnings", info)
		}
	}
	got, err := canvas.NewService(e.ctrl).Surfaces(savedA)
	if err != nil || len(got) != 2 {
		t.Fatalf("Surfaces() = %+v, %v; want 2", got, err)
	}
	if got[0].Revision != 4 || got[1].Input != surface.InputCancelled {
		t.Errorf("Surfaces() = %+v, want the saved revision and the form cancelled", got)
	}
	if n := len(e.launcher.launched()); n != 0 {
		t.Errorf("agent launched %d times, want 0", n)
	}
}

func TestRestore_KeepsTitleRulesOfANewSession(t *testing.T) {
	long := savedRecord(savedA, time.Now())
	long.Title = strings.Repeat("가", desktop.TitleRunes+5)
	broken := savedRecord(savedB, time.Now().Add(time.Minute))
	broken.Title = "bad \xff title"
	e := newSavedEnv(t, "exec cat", openSessions(t))

	if err := e.ctrl.Restore([]sessionstore.Record{long, broken}); err != nil {
		t.Fatalf("Restore() error = %v", err)
	}

	list := e.ctrl.Sessions().List()
	if len(list) != 2 {
		t.Fatalf("List() = %+v, want 2 sessions", list)
	}
	if want := strings.Repeat("가", desktop.TitleRunes); list[0].Title != want {
		t.Errorf("long title = %q, want the first %d runes", list[0].Title, desktop.TitleRunes)
	}
	if list[1].Title != "" {
		t.Errorf("invalid UTF-8 title = %q, want %q", list[1].Title, "")
	}
}

// Older versions saved "새 세션" as the title of a session without a user
// message. It comes back untitled so the UI shows its own text and the first
// user message still names the tab.
func TestRestore_OldDefaultTitleComesBackEmpty(t *testing.T) {
	rec := savedRecord(savedA, time.Now())
	rec.Title = "새 세션"
	e := newSavedEnv(t, "exec cat", openSessions(t))

	if err := e.ctrl.Restore([]sessionstore.Record{rec}); err != nil {
		t.Fatalf("Restore() error = %v", err)
	}

	list := e.ctrl.Sessions().List()
	if len(list) != 1 || list[0].Title != "" {
		t.Errorf("List() = %+v, want one session with an empty title", list)
	}
}

func TestRestore_SkipsBadRecords(t *testing.T) {
	bad := surface.Surface{ID: "x", Kind: "html", Payload: json.RawMessage(`{}`), Revision: 1}
	e := newSavedEnv(t, "exec cat", openSessions(t))

	err := e.ctrl.Restore([]sessionstore.Record{
		savedRecord(savedA, time.Now()),
		savedRecord(savedA, time.Now()),
		savedRecord(savedB, time.Now(), bad),
		savedRecord("../../escape", time.Now()),
	})

	if err == nil {
		t.Error("Restore() error = nil, want the skipped records reported")
	}
	if list := e.ctrl.Sessions().List(); len(list) != 1 || list[0].SessionID != savedA {
		t.Errorf("List() = %+v, want only %s", list, savedA)
	}
}

func TestRestore_ReopenResumesSavedTranscript(t *testing.T) {
	projects := claudeConfigDir(t)
	uuid := "c0ffee00-0000-4000-8000-000000000004"
	inside := filepath.Join(projects, uuid+".jsonl")
	writeTranscript(t, inside, userLine("u1", "hello again"))
	outside := filepath.Join(t.TempDir(), uuid+".jsonl")
	writeTranscript(t, outside, userLine("u1", "not mine"))

	tests := []struct {
		name, path, wantResume string
		wantErr                bool
	}{
		{"admitted", inside, uuid, false},
		{"outside the projects dir", outside, "", true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newSavedEnv(t, waitScript, openSessions(t))
			r := savedRecord(savedA, time.Now())
			r.Transcript = tt.path

			if err := e.ctrl.Restore([]sessionstore.Record{r}); (err != nil) != tt.wantErr {
				t.Fatalf("Restore() error = %v, want error %v", err, tt.wantErr)
			}
			if err := e.ctrl.Sessions().Reopen(savedA); err != nil {
				t.Fatalf("Reopen() error = %v", err)
			}

			if got := e.launcher.last(t).Resume; got != tt.wantResume {
				t.Errorf("Resume = %q, want %q", got, tt.wantResume)
			}
		})
	}
}

func TestRestore_ReadsChatFromSavedTranscript(t *testing.T) {
	projects := claudeConfigDir(t)
	path := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000005.jsonl")
	writeTranscript(t, path, userLine("u1", "hello again"), assistantLine("a2", "hi"))
	e := newSavedEnv(t, "exec cat", openSessions(t))
	r := savedRecord(savedA, time.Now())
	r.Transcript = path

	if err := e.ctrl.Restore([]sessionstore.Record{r}); err != nil {
		t.Fatalf("Restore() error = %v", err)
	}

	e.emit.waitFor(t, "chat:messages", func(ev event) bool {
		m, ok := ev.data.(desktop.ChatMessages)
		return ok && m.SessionID == savedA && len(m.Messages) == 2
	})
}

func TestRestore_ClearBeforeTheFirstPrompt(t *testing.T) {
	projects := claudeConfigDir(t)
	path := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000005.jsonl")
	writeTranscript(t, path, userLine("u1", "saved message"))
	e := newSavedEnv(t, waitScript, openSessions(t))
	r := savedRecord(savedA, time.Now())
	r.Transcript = path
	if err := e.ctrl.Restore([]sessionstore.Record{r}); err != nil {
		t.Fatal(err)
	}
	e.emit.waitFor(t, "restored messages", func(ev event) bool {
		m, ok := ev.data.(desktop.ChatMessages)
		return ok && m.SessionID == savedA && len(m.Messages) == 1
	})
	if err := e.ctrl.Sessions().Reopen(savedA); err != nil {
		t.Fatal(err)
	}
	e.postStatusPayload(t, "SessionEnd", map[string]string{"reason": "clear", "transcript_path": path})
	if e.ctrl.Sessions().List()[0].CanFork {
		t.Fatal("the previous transcript can still be forked after clear")
	}
	e.emit.waitFor(t, "empty conversation", func(ev event) bool {
		m, ok := ev.data.(desktop.ChatMessages)
		return ok && m.SessionID == savedA && m.Replace && len(m.Messages) == 0
	})
}

func TestRestore_SavedSessionsSurviveARestart(t *testing.T) {
	d := openSessions(t)
	first := newSavedEnv(t, "exec cat", d)
	id := first.newSession(t)
	renderChart(t, connect(t, first.launcher.last(t)), "bar")
	if err := first.ctrl.Close(closeCtx(t)); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	second := newSavedEnv(t, "exec cat", d)
	if err := second.ctrl.Restore(load(t, d)); err != nil {
		t.Fatalf("Restore() error = %v", err)
	}

	got, err := canvas.NewService(second.ctrl).Surfaces(id)
	if err != nil || len(got) != 1 || string(got[0].Payload) != `{"mark":"bar"}` {
		t.Errorf("Surfaces() after restart = %+v, %v; want the chart", got, err)
	}
}

func TestRestore_ReappliesSavedModelSettings(t *testing.T) {
	d := openSessions(t)
	first := newSavedEnv(t, waitScript, d)
	id := first.newSession(t)
	if err := first.ctrl.Sessions().ChangeModel(id, "opus", "medium", true); err != nil {
		t.Fatal(err)
	}
	if err := first.ctrl.Close(closeCtx(t)); err != nil {
		t.Fatal(err)
	}
	second := newSavedEnv(t, waitScript, d)
	if err := second.ctrl.Restore(load(t, d)); err != nil {
		t.Fatal(err)
	}
	if !second.ctrl.Sessions().List()[0].FastModeRequested {
		t.Fatal("fast mode request went missing after app restart")
	}
	if err := second.ctrl.Sessions().Reopen(id); err != nil {
		t.Fatal(err)
	}
	launch := second.launcher.last(t)
	if launch.Model != "opus" || launch.Effort != "medium" {
		t.Fatalf("reopened with model %q and effort %q", launch.Model, launch.Effort)
	}
}

func TestRestore_RestoredSessionCanBeClosed(t *testing.T) {
	d := openSessions(t)
	if err := d.Save(savedRecord(savedA, time.Now())); err != nil {
		t.Fatal(err)
	}
	e := newSavedEnv(t, "exec cat", d)
	if err := e.ctrl.Restore(load(t, d)); err != nil {
		t.Fatalf("Restore() error = %v", err)
	}

	if err := e.ctrl.Sessions().Close(savedA); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	if records := load(t, d); len(records) != 0 {
		t.Errorf("saved = %+v, want none", records)
	}
}

func TestSave_AppExitMidReplyMarksInterrupted(t *testing.T) {
	projects := claudeConfigDir(t)
	d := openSessions(t)
	e := newSavedEnv(t, "exec cat", d)
	reach := func(id string, status session.Status) {
		t.Helper()
		e.emit.sessionChanged(t, id, string(status), func(info desktop.SessionInfo) bool {
			return info.Status == status
		})
	}
	working := e.newSession(t)
	path := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000005.jsonl")
	writeTranscript(t, path, userLine("u1", "long job"))
	e.postPromptHook(t, path)
	reach(working, session.StatusWorking)
	blocked := e.newSession(t)
	blockedPath := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000007.jsonl")
	writeTranscript(t, blockedPath, userLine("u1", "risky job"))
	e.postPromptHook(t, blockedPath)
	e.postStatusPayload(t, "PermissionRequest", map[string]string{})
	reach(blocked, session.StatusBlocked)
	noTranscript := e.newSession(t)
	e.postStatusPayload(t, "UserPromptSubmit", map[string]string{})
	reach(noTranscript, session.StatusWorking)
	e.newSession(t)

	if err := e.ctrl.Close(closeCtx(t)); err != nil {
		t.Fatalf("Controller.Close() error = %v", err)
	}

	for _, r := range load(t, d) {
		if want := r.SessionID == working || r.SessionID == blocked; r.Interrupted != want {
			t.Errorf("session %s interrupted = %v, want %v", r.SessionID, r.Interrupted, want)
		}
	}
}

func TestRestore_InterruptedUntilReopened(t *testing.T) {
	projects := claudeConfigDir(t)
	path := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000006.jsonl")
	writeTranscript(t, path, userLine("u1", "long job"))
	d := openSessions(t)
	e := newSavedEnv(t, waitScript, d)
	r := savedRecord(savedA, time.Now())
	r.Transcript, r.Interrupted = path, true
	noPath := savedRecord(savedB, time.Now())
	noPath.Interrupted = true

	if err := e.ctrl.Restore([]sessionstore.Record{r, noPath}); err != nil {
		t.Fatalf("Restore() error = %v", err)
	}
	list := e.ctrl.Sessions().List()
	if !list[0].Interrupted || list[1].Interrupted {
		t.Fatalf("interrupted = %v, %v; want only the session with a transcript", list[0].Interrupted, list[1].Interrupted)
	}

	if err := e.ctrl.Sessions().Reopen(savedA); err != nil {
		t.Fatalf("Reopen() error = %v", err)
	}
	if e.ctrl.Sessions().List()[0].Interrupted {
		t.Error("reopened session still interrupted")
	}
	waitSaved(t, d, savedA, "interrupted cleared", func(r sessionstore.Record) bool { return !r.Interrupted })
}
