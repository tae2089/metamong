package desktop

import (
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// runPrefix starts the name of each app run's attachment folder.
const runPrefix = "run-"

// lockName is the file each run holds locked while it is alive.
const lockName = ".lock"

// unlockedGrace is how long ago a run's folder or lock file must have been
// last modified before another run treats it as ended. A new run creates
// its folder, then its lock file, then locks it, so a younger folder or
// unlocked lock file may belong to a run still starting.
const unlockedGrace = time.Minute

// errLockUnsupported reports that this platform cannot tell a live run
// from an ended one, so other runs' folders are left alone.
var errLockUnsupported = errors.New("file locking not supported")

// AttachmentRoot is the attachment folder of one app run. It holds a lock
// file for as long as the app runs, so the next run can tell whether a
// folder belongs to a run that ended without cleaning up (spec §4.6).
type AttachmentRoot struct {
	dir  string
	lock *os.File
}

// OpenAttachmentRoot creates a new folder for this run under parent and
// removes folders that earlier runs left behind when they crashed.
func OpenAttachmentRoot(parent string) (*AttachmentRoot, error) {
	if err := os.MkdirAll(parent, 0o700); err != nil {
		return nil, fmt.Errorf("create attachment parent: %w", err)
	}
	dir, err := os.MkdirTemp(parent, runPrefix)
	if err != nil {
		return nil, fmt.Errorf("create attachment folder: %w", err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		_ = os.RemoveAll(dir)
		return nil, fmt.Errorf("open attachment folder: %w", err)
	}
	lock, err := root.OpenFile(lockName, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o600)
	_ = root.Close()
	if err != nil {
		_ = os.RemoveAll(dir)
		return nil, fmt.Errorf("create attachment lock: %w", err)
	}
	// The folder is new, so nothing else can hold its lock. Without
	// locking support the run still works; it only skips the sweep.
	if _, err := tryLock(lock); err != nil && !errors.Is(err, errLockUnsupported) {
		_ = lock.Close()
		_ = os.RemoveAll(dir)
		return nil, fmt.Errorf("lock attachment folder: %w", err)
	}
	r := &AttachmentRoot{dir: dir, lock: lock}
	sweepEndedRuns(parent, filepath.Base(dir))
	return r, nil
}

// Dir is the absolute path of this run's attachment folder.
func (r *AttachmentRoot) Dir() string { return r.dir }

// Close releases the lock and removes this run's folder.
func (r *AttachmentRoot) Close() error {
	closeErr := r.lock.Close()
	if err := os.RemoveAll(r.dir); err != nil {
		return fmt.Errorf("remove attachment folder: %w", err)
	}
	if closeErr != nil {
		return fmt.Errorf("release attachment lock: %w", closeErr)
	}
	return nil
}

// sweepEndedRuns removes the run folders under parent whose run has
// ended. A folder whose lock can be taken belongs to an ended run. A
// folder without a lock file is removed only after unlockedGrace.
func sweepEndedRuns(parent, own string) {
	if !lockSupported {
		return
	}
	entries, err := os.ReadDir(parent)
	if err != nil {
		slog.Warn("list attachment folders", "err", err)
		return
	}
	root, err := os.OpenRoot(parent)
	if err != nil {
		slog.Warn("open attachment parent", "err", err)
		return
	}
	defer func() { _ = root.Close() }()
	for _, e := range entries {
		name := e.Name()
		if name == own || !e.IsDir() || !strings.HasPrefix(name, runPrefix) {
			continue
		}
		ended, err := runEnded(root, name)
		if err != nil {
			if !errors.Is(err, errLockUnsupported) {
				slog.Warn("check attachment folder", "folder", name, "err", err)
			}
			continue
		}
		if !ended {
			continue
		}
		if err := root.RemoveAll(name); err != nil {
			slog.Warn("remove attachment folder", "folder", name, "err", err)
		}
	}
}

// runEnded reports whether the run that owns folder name has ended.
func runEnded(root *os.Root, name string) (bool, error) {
	f, err := root.Open(filepath.Join(name, lockName))
	if errors.Is(err, os.ErrNotExist) {
		info, err := root.Stat(name)
		if err != nil {
			return false, err
		}
		return time.Since(info.ModTime()) > unlockedGrace, nil
	}
	if err != nil {
		return false, err
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil {
		return false, err
	}
	if time.Since(info.ModTime()) <= unlockedGrace {
		return false, nil
	}
	return tryLock(f)
}
