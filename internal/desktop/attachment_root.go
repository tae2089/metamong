package desktop

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/doodlincorp/metamong/internal/workdir"
)

// attachmentsName is the folder in the agent's working directory that holds
// the run folders.
const attachmentsName = ".attachments"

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
//
// Every change goes through handles opened on the folders, not through
// their paths: the folders can sit in the agent's working directory, where
// the agent may swap a path for a link (spec §4.6).
type AttachmentRoot struct {
	dir    string
	name   string
	parent *os.Root
	root   *os.Root
	lock   *os.File
}

// OpenWorkAttachments opens this run's attachment folder in .attachments of
// the agent's working directory workDir, so Claude reads attachments
// without a permission prompt. It refuses an unsafe workDir (spec §4.2) and
// an .attachments that leads outside workDir.
func OpenWorkAttachments(workDir string) (*AttachmentRoot, error) {
	if _, err := workdir.Prepare(workDir); err != nil {
		return nil, fmt.Errorf("prepare work folder: %w", err)
	}
	work, err := os.OpenRoot(workDir)
	if err != nil {
		return nil, fmt.Errorf("open agent working directory: %w", err)
	}
	defer func() { _ = work.Close() }()
	if err := work.Mkdir(attachmentsName, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
		return nil, fmt.Errorf("create attachment parent: %w", err)
	}
	parent, err := work.OpenRoot(attachmentsName)
	if err != nil {
		return nil, fmt.Errorf("open attachment parent: %w", err)
	}
	return openRun(parent, filepath.Join(workDir, attachmentsName))
}

// OpenAttachmentRoot creates a new folder for this run under parent and
// removes folders that earlier runs left behind when they crashed.
func OpenAttachmentRoot(parent string) (*AttachmentRoot, error) {
	if err := os.MkdirAll(parent, 0o700); err != nil {
		return nil, fmt.Errorf("create attachment parent: %w", err)
	}
	root, err := os.OpenRoot(parent)
	if err != nil {
		return nil, fmt.Errorf("open attachment parent: %w", err)
	}
	return openRun(root, parent)
}

// openRun creates this run's folder in parent, found at parentDir, and
// takes ownership of parent.
func openRun(parent *os.Root, parentDir string) (*AttachmentRoot, error) {
	name, err := runName()
	if err != nil {
		_ = parent.Close()
		return nil, err
	}
	if err := parent.Mkdir(name, 0o700); err != nil {
		_ = parent.Close()
		return nil, fmt.Errorf("create attachment folder: %w", err)
	}
	r := &AttachmentRoot{dir: filepath.Join(parentDir, name), name: name, parent: parent}
	if err := r.lockRun(); err != nil {
		_ = r.Close()
		return nil, err
	}
	sweepEndedRuns(parent, name)
	return r, nil
}

// runName returns a new random run folder name.
func runName() (string, error) {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("attachment folder name: %w", err)
	}
	return runPrefix + hex.EncodeToString(b), nil
}

// lockRun opens the run folder and locks its lock file.
func (r *AttachmentRoot) lockRun() error {
	root, err := r.parent.OpenRoot(r.name)
	if err != nil {
		return fmt.Errorf("open attachment folder: %w", err)
	}
	r.root = root
	lock, err := root.OpenFile(lockName, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o600)
	if err != nil {
		return fmt.Errorf("create attachment lock: %w", err)
	}
	r.lock = lock
	// The folder is new, so nothing else can hold its lock. Without
	// locking support the run still works; it only skips the sweep.
	if _, err := tryLock(lock); err != nil && !errors.Is(err, errLockUnsupported) {
		return fmt.Errorf("lock attachment folder: %w", err)
	}
	return nil
}

// Dir is the absolute path of this run's attachment folder.
func (r *AttachmentRoot) Dir() string { return r.dir }

// Close releases the lock and removes this run's folder.
func (r *AttachmentRoot) Close() error {
	var errs []error
	if r.lock != nil {
		if err := r.lock.Close(); err != nil {
			errs = append(errs, fmt.Errorf("release attachment lock: %w", err))
		}
	}
	if r.root != nil {
		_ = r.root.Close() // a directory handle has nothing to flush; removal below reports failures
	}
	if err := r.parent.RemoveAll(r.name); err != nil {
		errs = append(errs, fmt.Errorf("remove attachment folder: %w", err))
	}
	_ = r.parent.Close() // a directory handle has nothing to flush; removal was reported above
	return errors.Join(errs...)
}

// sessionFolder creates the folder of a session if it is missing and
// returns a handle on it and its path.
func (r *AttachmentRoot) sessionFolder(sessionID string) (*os.Root, string, error) {
	if err := r.root.Mkdir(sessionID, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
		return nil, "", fmt.Errorf("create session attachment folder: %w", err)
	}
	root, err := r.root.OpenRoot(sessionID)
	if err != nil {
		return nil, "", fmt.Errorf("open session attachment folder: %w", err)
	}
	return root, filepath.Join(r.dir, sessionID), nil
}

// removeSession deletes the folder of a session.
func (r *AttachmentRoot) removeSession(sessionID string) error {
	return r.root.RemoveAll(sessionID)
}

// sweepEndedRuns removes the run folders under parent whose run has
// ended. A folder whose lock can be taken belongs to an ended run. A
// folder without a lock file is removed only after unlockedGrace.
func sweepEndedRuns(root *os.Root, own string) {
	if !lockSupported {
		return
	}
	dir, err := root.Open(".")
	if err != nil {
		slog.Warn("list attachment folders", "err", err)
		return
	}
	entries, err := dir.ReadDir(-1)
	_ = dir.Close() // read-only
	if err != nil {
		slog.Warn("list attachment folders", "err", err)
		return
	}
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
