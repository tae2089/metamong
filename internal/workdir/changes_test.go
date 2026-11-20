package workdir_test

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/doodlincorp/metamong/internal/workdir"
)

func TestWorkspaceChangesReportOnlyVisibleFiles(t *testing.T) {
	dir := t.TempDir()
	write := func(name, contents string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(contents), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("edited.txt", "a")
	write("removed.txt", "a")
	before, err := workdir.CaptureChanges(dir)
	if err != nil {
		t.Fatal(err)
	}
	write("edited.txt", "changed")
	write("added.txt", "new")
	write(".hidden", "ignored")
	if err := os.Remove(filepath.Join(dir, "removed.txt")); err != nil {
		t.Fatal(err)
	}
	after, err := workdir.CaptureChanges(dir)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"added.txt", "edited.txt", "removed.txt"}
	if got := before.ChangedPaths(after); !reflect.DeepEqual(got, want) {
		t.Fatalf("changed paths = %v, want %v", got, want)
	}
}
