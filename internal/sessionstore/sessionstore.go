// Package sessionstore keeps sessions on disk so they come back after the
// app restarts (spec §4.8). It reads and writes files only; what to save and
// how to restore it belong to internal/desktop.
package sessionstore

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/tae2089/metamong/internal/surface"
)

var (
	// ErrUnsafe means the directory is not safe to keep sessions in.
	ErrUnsafe = errors.New("unsafe session directory")
	// ErrInvalidRecord means a record cannot be saved or a file cannot be read
	// as a record.
	ErrInvalidRecord = errors.New("invalid session record")
)

// validID matches the IDs that internal/desktop creates (its savedIDPattern). Only these
// become file names, so a record can never name a path outside the directory.
var validID = regexp.MustCompile(`^[0-9a-f]{32}$`)

const ext = ".json"

// Record is what one session file holds.
type Record struct {
	SessionID      string            `json:"session_id"`
	Title          string            `json:"title"`
	Created        time.Time         `json:"created"`
	SessionFile    string            `json:"session_file,omitempty"`
	Provider       string            `json:"provider,omitempty"`
	Model          string            `json:"model,omitempty"`
	ThinkingLevel  string            `json:"thinking_level,omitempty"`
	PermissionMode string            `json:"permission_mode,omitempty"`
	Surfaces       []surface.Surface `json:"surfaces"`
	// Legacy fields kept for backwards compatibility when decoding older records.
	Transcript  string `json:"transcript,omitempty"`
	Effort      string `json:"effort,omitempty"`
	FastMode    *bool  `json:"fast_mode,omitempty"`
	Interrupted bool   `json:"interrupted,omitempty"`
}

// DefaultPath returns <user config dir>/metamong/sessions.
func DefaultPath() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("find user config directory: %w", err)
	}
	return filepath.Join(base, "metamong", "sessions"), nil
}

// Dir is a directory of session files. It is safe for concurrent use when
// callers do not save the same session at the same time.
type Dir struct {
	path string
}

// Open creates path with mode 0700 if it is missing and checks it without
// following a symbolic link. It returns ErrUnsafe when path is a symbolic
// link, is not a directory, is owned by another user, or is writable by
// group or others.
func Open(path string) (*Dir, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, fmt.Errorf("create session directory: %w", err)
	}
	if err := os.Mkdir(path, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
		return nil, fmt.Errorf("create session directory: %w", err)
	}
	info, err := os.Lstat(path)
	if err != nil {
		return nil, fmt.Errorf("check session directory: %w", err)
	}
	if reason := unsafeReason(info); reason != "" {
		return nil, fmt.Errorf("%w: %s", ErrUnsafe, reason)
	}
	return &Dir{path: path}, nil
}

func unsafeReason(info fs.FileInfo) string {
	switch {
	case info.Mode()&fs.ModeSymlink != 0:
		return "is a symbolic link"
	case !info.IsDir():
		return "is not a directory"
	case info.Mode().Perm()&0o022 != 0:
		return "is writable by group or others"
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || int(st.Uid) != os.Getuid() {
		return "is not owned by the current user"
	}
	return ""
}

// Save writes r to its file with mode 0600. It writes a temporary file first
// and renames it, so a reader never sees half a record.
func (d *Dir) Save(r Record) error {
	if !validID.MatchString(r.SessionID) {
		return fmt.Errorf("%w: bad session id", ErrInvalidRecord)
	}
	data, err := json.Marshal(r)
	if err != nil {
		return fmt.Errorf("encode session %s: %w", r.SessionID, err)
	}
	tmp, err := os.CreateTemp(d.path, r.SessionID+".*.tmp")
	if err != nil {
		return fmt.Errorf("save session %s: %w", r.SessionID, err)
	}
	defer func() { _ = os.Remove(tmp.Name()) }() // fails after the rename, which is fine
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("save session %s: %w", r.SessionID, err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("save session %s: %w", r.SessionID, err)
	}
	if err := os.Rename(tmp.Name(), d.file(r.SessionID)); err != nil {
		return fmt.Errorf("save session %s: %w", r.SessionID, err)
	}
	return nil
}

// Delete removes the file of sessionID. A missing file is not an error.
func (d *Dir) Delete(sessionID string) error {
	if !validID.MatchString(sessionID) {
		return fmt.Errorf("%w: bad session id", ErrInvalidRecord)
	}
	if err := os.Remove(d.file(sessionID)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("delete session %s: %w", sessionID, err)
	}
	return nil
}

// Load reads every session file, oldest Created first. It skips files it
// cannot read as a record and reports them in the error, wrapping
// ErrInvalidRecord, next to the records it did read. It never removes a file.
func (d *Dir) Load() ([]Record, error) {
	entries, err := os.ReadDir(d.path)
	if err != nil {
		return nil, fmt.Errorf("read session directory: %w", err)
	}
	var records []Record
	var errs []error
	for _, e := range entries {
		id, ok := strings.CutSuffix(e.Name(), ext)
		if !ok || !e.Type().IsRegular() {
			continue
		}
		r, err := d.read(id)
		if err != nil {
			errs = append(errs, fmt.Errorf("%w: %s: %w", ErrInvalidRecord, e.Name(), err))
			continue
		}
		records = append(records, r)
	}
	slices.SortStableFunc(records, func(a, b Record) int {
		return cmp.Or(a.Created.Compare(b.Created), strings.Compare(a.SessionID, b.SessionID))
	})
	return records, errors.Join(errs...)
}

func (d *Dir) read(id string) (Record, error) {
	if !validID.MatchString(id) {
		return Record{}, errors.New("bad file name")
	}
	data, err := os.ReadFile(d.file(id))
	if err != nil {
		return Record{}, err
	}
	var r Record
	if err := json.Unmarshal(data, &r); err != nil {
		return Record{}, errors.New("not a session record")
	}
	if r.SessionID != id {
		return Record{}, errors.New("session id does not match the file name")
	}
	return r, nil
}

func (d *Dir) file(id string) string { return filepath.Join(d.path, id+ext) }
