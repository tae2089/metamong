package mod_test

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/tae2089/metamong/internal/mod"
	"github.com/tae2089/metamong/internal/surface"
)

func TestCustomMod_SaveApproveDiffAndReapprovalOnEdit(t *testing.T) {
	dir := t.TempDir()
	fetcher := &fakeFetcher{val: map[string]any{"count": 7}}
	target := newFakeTarget()

	mgr, err := mod.OpenManager(dir, fetcher, target, nil)
	if err != nil {
		t.Fatalf("OpenManager: %v", err)
	}
	defer mgr.Close()

	svc := mgr.Service()

	// 1. Save a new custom mod -> starts unapproved with PendingDiff.
	v1Code := "<div>Hello v1</div>"
	view, err := svc.SaveCustomMod("kanban", "My Kanban", v1Code, "", nil, 10)
	if err != nil {
		t.Fatalf("SaveCustomMod v1: %v", err)
	}
	if !view.NeedsApproval || view.Mod.Approved || view.Mod.Type != mod.TypeCustom {
		t.Fatalf("expected unapproved custom mod, got %+v", view)
	}
	if len(view.PendingDiff) == 0 {
		t.Fatal("expected PendingDiff for new custom mod")
	}

	// 2. Cannot enable before approval.
	if err := svc.SetEnabled("s1", "kanban", true); err == nil {
		t.Fatal("expected error enabling unapproved custom mod")
	}

	// 3. Approve & enable -> renders KindCustomMod onto canvas immediately.
	if err := svc.ApproveAndEnable("s1", "kanban"); err != nil {
		t.Fatalf("ApproveAndEnable: %v", err)
	}
	assertRenderedCustomMod(t, target, "kanban", v1Code)

	// 4. Editing code invalidates approval, stops running, and produces a diff.
	v2Code := "<div>Hello v1</div>\n<p>Updated v2</p>"
	view2, err := svc.SaveCustomMod("kanban", "My Kanban", v2Code, "sales.daily", nil, 5)
	if err != nil {
		t.Fatalf("SaveCustomMod v2: %v", err)
	}
	if !view2.NeedsApproval || view2.Mod.Approved || view2.Running {
		t.Fatalf("expected edit to require re-approval and pause mod: %+v", view2)
	}
	assertDiffHasAdd(t, view2.PendingDiff, "<p>Updated v2</p>")
}

func assertRenderedCustomMod(t *testing.T, target *fakeTarget, modID, wantCode string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && target.count() == 0 {
		time.Sleep(20 * time.Millisecond)
	}
	cards := target.store.List()
	if len(cards) != 1 || cards[0].Kind != surface.KindCustomMod {
		t.Fatalf("unexpected rendered card: %+v", cards)
	}
	var payload struct {
		ModID    string `json:"mod_id"`
		CodeHash string `json:"code_hash"`
		HTML     string `json:"html"`
	}
	if err := json.Unmarshal(cards[0].Payload, &payload); err != nil {
		t.Fatalf("unmarshal custom-mod payload: %v", err)
	}
	if payload.ModID != modID || payload.HTML != wantCode || payload.CodeHash != mod.CodeHash(wantCode) {
		t.Fatalf("unexpected payload: %+v", payload)
	}
}

func assertDiffHasAdd(t *testing.T, diff []mod.DiffLine, want string) {
	t.Helper()
	for _, d := range diff {
		if d.Kind == "add" && d.Text == want {
			return
		}
	}
	t.Fatalf("expected diff to contain added line %q, got %+v", want, diff)
}
