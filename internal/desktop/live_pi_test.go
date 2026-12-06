package desktop_test

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/tae2089/metamong/internal/desktop"
	"github.com/tae2089/metamong/internal/pisession"
)

// TestLivePi exercises a real local `pi --mode rpc` subprocess with Metamong's
// embedded extension and verifies end-to-end render_ui delivery.
// Opt-in via METAMONG_LIVE_PI=1.
func TestLivePi(t *testing.T) {
	if os.Getenv("METAMONG_LIVE_PI") != "1" {
		t.Skip("set METAMONG_LIVE_PI=1 to run live pi integration test")
	}

	dir := t.TempDir()
	sdir := t.TempDir()
	em := newCaptureEmitter()

	ctrl := desktop.NewController(desktop.Config{
		Launcher:   pisession.PiCLI{},
		Emitter:    em,
		Dir:        dir,
		SessionDir: sdir,
	})
	defer func() { _ = ctrl.Close(context.Background()) }()

	svc := ctrl.Sessions()
	sid, err := svc.New()
	if err != nil {
		t.Fatalf("New(): %v", err)
	}
	info := svc.List()[0]
	t.Logf("Started live Pi session=%s provider=%s model=%s thinking=%s", sid, info.Provider, info.ModelID, info.ThinkingLevel)

	models, err := svc.AvailableModels(sid)
	if err != nil {
		t.Fatalf("AvailableModels: %v", err)
	}
	t.Logf("Available models: %d", len(models))

	prompt := `Use the render_ui tool right now to draw a tiny vega-lite bar chart with surface_id "live_chart", title "Live Test", and 2 inline data points. Reply with one short sentence after.`
	if err := svc.Send(sid, prompt); err != nil {
		t.Fatalf("Send: %v", err)
	}

	waitFor(t, 60*time.Second, func() bool {
		list := svc.List()
		return len(list) == 1 && (list[0].Status == pisession.StatusDone || list[0].Status == pisession.StatusExited)
	})

	msgs, err := svc.Messages(sid)
	if err != nil {
		t.Fatalf("Messages: %v", err)
	}
	t.Logf("Messages: %d", len(msgs))
	for _, m := range msgs {
		t.Logf("  [%s] tools=%d err=%v text=%q", m.Role, len(m.Tools), m.IsError, m.Text)
		for _, tc := range m.Tools {
			t.Logf("    tool=%s err=%v dur=%dms out=%q", tc.Name, tc.IsError, tc.DurationMs, tc.Output)
		}
	}

	st, err := ctrl.Store(sid)
	if err != nil {
		t.Fatalf("Store: %v", err)
	}
	surfaces := st.List()
	if len(surfaces) == 0 {
		t.Fatalf("expected at least 1 rendered surface, got 0")
	}
	t.Logf("Rendered surface: id=%s kind=%s title=%q rev=%d", surfaces[0].ID, surfaces[0].Kind, surfaces[0].Title, surfaces[0].Revision)
}
