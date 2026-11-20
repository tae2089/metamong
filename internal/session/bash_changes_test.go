package session

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestBashChangesDropsPendingCallsForClearedConversation(t *testing.T) {
	dir := t.TempDir()
	tracker := bashChanges{dir: dir}
	const previous = `{"tool_name":"Bash","tool_use_id":"old","transcript_path":"old.jsonl"}`
	const current = `{"tool_name":"Bash","tool_use_id":"new","transcript_path":"new.jsonl"}`
	tracker.observe("PreBash", []byte(previous))
	tracker.observe("PreBash", []byte(current))
	tracker.observe("SessionEnd", []byte(`{"reason":"clear","transcript_path":"old.jsonl"}`))
	if err := os.WriteFile(filepath.Join(dir, "new.txt"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if got := tracker.observe("PostToolUse", []byte(previous)); len(got) != 0 {
		t.Fatalf("cleared call produced changes: %v", got)
	}
	if got := tracker.observe("PostToolUse", []byte(current)); !slices.Equal(got, []string{"new.txt"}) {
		t.Fatalf("current call changes = %v", got)
	}
}

func TestBashChangesContinuesAfterMissingCompletionHooks(t *testing.T) {
	dir := t.TempDir()
	tracker := bashChanges{dir: dir}
	for i := range 8 {
		tracker.observe("PreBash", fmt.Appendf(nil, `{"tool_name":"Bash","tool_use_id":"lost-%d"}`, i))
	}
	const current = `{"tool_name":"Bash","tool_use_id":"current"}`
	tracker.observe("PreBash", []byte(current))
	if err := os.WriteFile(filepath.Join(dir, "new.txt"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if got := tracker.observe("PostToolUse", []byte(current)); !slices.Equal(got, []string{"new.txt"}) {
		t.Fatalf("new Bash call changes = %v", got)
	}
}

func TestBashChangesMatchPreAndPostToolUse(t *testing.T) {
	dir := t.TempDir()
	tracker := bashChanges{dir: dir}
	const call = `{"tool_name":"Bash","tool_use_id":"first"}`
	tracker.observe("PreBash", []byte(call))
	if err := os.WriteFile(filepath.Join(dir, "created.txt"), []byte("changed"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := tracker.observe("PostToolUse", []byte(`{"tool_name":"Bash","tool_use_id":"other"}`)); len(got) != 0 {
		t.Fatalf("unmatched call produced changes: %v", got)
	}
	if got := tracker.observe("PostToolUse", []byte(call)); !slices.Equal(got, []string{"created.txt"}) {
		t.Fatalf("matched call changes = %v", got)
	}
	if got := tracker.observe("PostToolUse", []byte(call)); len(got) != 0 {
		t.Fatalf("repeated completion produced changes: %v", got)
	}
}
