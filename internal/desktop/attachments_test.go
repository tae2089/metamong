package desktop_test

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/tae2089/metamong/internal/desktop"
)

func openRoot(t *testing.T, parent string) *desktop.AttachmentRoot {
	t.Helper()
	r, err := desktop.OpenAttachmentRoot(parent)
	if err != nil {
		t.Fatalf("OpenAttachmentRoot() error = %v", err)
	}
	t.Cleanup(func() { _ = r.Close() })
	return r
}

func assertRemoved(t *testing.T, path string) {
	t.Helper()
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("%s still exists (err=%v)", path, err)
	}
}

func TestOpenAttachmentRoot_RemovesFoldersOfEndedRuns(t *testing.T) {
	parent := t.TempDir()
	ended := filepath.Join(parent, "run-ended")
	if err := os.MkdirAll(filepath.Join(ended, "s_1"), 0o700); err != nil {
		t.Fatal(err)
	}
	lock := filepath.Join(ended, ".lock")
	if err := os.WriteFile(lock, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Hour)
	if err := os.Chtimes(lock, old, old); err != nil {
		t.Fatal(err)
	}

	r := openRoot(t, parent)

	assertRemoved(t, ended)
	if info, err := os.Stat(r.Dir()); err != nil || !info.IsDir() {
		t.Errorf("own folder %s: %v", r.Dir(), err)
	}
}

func TestOpenAttachmentRoot_KeepsFolderOfRunningApp(t *testing.T) {
	parent := t.TempDir()
	running := openRoot(t, parent)
	path := filepath.Join(running.Dir(), "s_1", "a.txt")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}

	openRoot(t, parent)

	if _, err := os.Stat(path); err != nil {
		t.Errorf("running app's attachment: %v", err)
	}
}

func TestOpenAttachmentRoot_KeepsNewFolderWithoutLock(t *testing.T) {
	parent := t.TempDir()
	starting := filepath.Join(parent, "run-starting")
	if err := os.Mkdir(starting, 0o700); err != nil {
		t.Fatal(err)
	}

	openRoot(t, parent)

	if _, err := os.Stat(starting); err != nil {
		t.Errorf("folder of a starting run: %v", err)
	}
}

// A run that has just created its lock file has not locked it yet, so a
// new unlocked lock file does not yet mean the run has ended.
func TestOpenAttachmentRoot_KeepsNewUnlockedLock(t *testing.T) {
	parent := t.TempDir()
	starting := filepath.Join(parent, "run-starting")
	if err := os.Mkdir(starting, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(starting, ".lock"), nil, 0o600); err != nil {
		t.Fatal(err)
	}

	openRoot(t, parent)

	if _, err := os.Stat(starting); err != nil {
		t.Errorf("folder of a starting run: %v", err)
	}
}

func TestOpenAttachmentRoot_KeepsOtherEntries(t *testing.T) {
	parent := t.TempDir()
	other := filepath.Join(parent, "notes")
	if err := os.Mkdir(other, 0o700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(parent, "run-file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Hour)
	for _, p := range []string{other, file} {
		if err := os.Chtimes(p, old, old); err != nil {
			t.Fatal(err)
		}
	}

	openRoot(t, parent)

	for _, p := range []string{other, file} {
		if _, err := os.Stat(p); err != nil {
			t.Errorf("%s: %v", filepath.Base(p), err)
		}
	}
}

func TestOpenAttachmentRoot_FailsWhenParentIsFile(t *testing.T) {
	parent := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(parent, nil, 0o600); err != nil {
		t.Fatal(err)
	}

	if _, err := desktop.OpenAttachmentRoot(parent); err == nil {
		t.Fatal("OpenAttachmentRoot() error = nil, want error")
	}
}

func TestOpenAttachmentRoot_RemovesOldFolderWithoutLock(t *testing.T) {
	parent := t.TempDir()
	stale := filepath.Join(parent, "run-stale")
	if err := os.Mkdir(stale, 0o700); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Hour)
	if err := os.Chtimes(stale, old, old); err != nil {
		t.Fatal(err)
	}

	openRoot(t, parent)

	assertRemoved(t, stale)
}

func TestAttachmentRoot_Close_RemovesFolder(t *testing.T) {
	r, err := desktop.OpenAttachmentRoot(t.TempDir())
	if err != nil {
		t.Fatalf("OpenAttachmentRoot() error = %v", err)
	}

	if err := r.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	assertRemoved(t, r.Dir())
}

func TestOpenWorkAttachments_PutsRunFolderInWorkDir(t *testing.T) {
	work := t.TempDir()

	r, err := desktop.OpenWorkAttachments(work)
	if err != nil {
		t.Fatalf("OpenWorkAttachments() error = %v", err)
	}
	t.Cleanup(func() { _ = r.Close() })

	if got := filepath.Dir(r.Dir()); got != filepath.Join(work, ".attachments") {
		t.Errorf("run folder parent = %q, want %q", got, filepath.Join(work, ".attachments"))
	}
}

func TestOpenWorkAttachments_RefusesUnsafeWorkDir(t *testing.T) {
	target := t.TempDir()
	work := filepath.Join(t.TempDir(), "work")
	if err := os.Symlink(target, work); err != nil {
		t.Fatal(err)
	}

	if _, err := desktop.OpenWorkAttachments(work); err == nil {
		t.Fatal("OpenWorkAttachments() error = nil, want error")
	}
	if n := entryCount(t, target); n != 0 {
		t.Errorf("link target holds %d entries, want 0", n)
	}
}

// The agent can write in its working directory, so it can replace
// .attachments with a link to a folder outside it.
func TestOpenWorkAttachments_RefusesLinkLeavingWorkDir(t *testing.T) {
	work, outside := t.TempDir(), t.TempDir()
	if err := os.Symlink(outside, filepath.Join(work, ".attachments")); err != nil {
		t.Fatal(err)
	}

	if _, err := desktop.OpenWorkAttachments(work); err == nil {
		t.Fatal("OpenWorkAttachments() error = nil, want error")
	}
	if n := entryCount(t, outside); n != 0 {
		t.Errorf("link target holds %d entries, want 0", n)
	}
}

// entryCount returns the number of entries in dir.
func entryCount(t *testing.T, dir string) int {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("ReadDir(%s) error = %v", dir, err)
	}
	return len(entries)
}
