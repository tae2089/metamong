package session

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// TranscriptSink receives the agent's transcript file path. Calls are
// serialized, and each one is made only when the path changes.
// TranscriptPath must not call back into the Session.
type TranscriptSink interface {
	TranscriptPath(sessionID, path string)
}

// maxHookBody is the largest hook request body read for transcript_path
// (spec §4.4).
const maxHookBody = 1 << 20

// transcriptReporter takes transcript_path from hook bodies, admits it
// (spec §4.6), and passes changes to a TranscriptSink.
type transcriptReporter struct {
	sessionID string
	sink      TranscriptSink
	// projects is <Claude config dir>/projects. It may not exist yet, so
	// its symlinks are resolved on each admission.
	projects string

	mu      sync.Mutex // guards last and stopped, and serializes sink calls
	last    string
	cleared map[string]struct{}
	stopped bool
}

// newTranscriptReporter returns nil when sink is nil.
func newTranscriptReporter(sessionID string, sink TranscriptSink, initialPath string) *transcriptReporter {
	if sink == nil {
		return nil
	}
	return &transcriptReporter{sessionID: sessionID, sink: sink, projects: claudeProjectsDir(), last: initialPath}
}

// claudeProjectsDir returns <Claude config dir>/projects, or "" when the home
// directory is unknown.
func claudeProjectsDir() string {
	dir := os.Getenv("CLAUDE_CONFIG_DIR")
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return ""
		}
		dir = filepath.Join(home, ".claude")
	}
	return filepath.Join(dir, "projects")
}

// readHookBody enforces the shared limit without logging hook contents.
func readHookBody(w http.ResponseWriter, body io.ReadCloser) []byte {
	b, err := io.ReadAll(http.MaxBytesReader(w, body, maxHookBody))
	if err != nil {
		slog.Warn("ignored hook body", "reason", "unreadable or over 1 MiB")
		return nil
	}
	return b
}

// fromBody reports the transcript_path if admitted.
func (r *transcriptReporter) fromBody(b []byte) {
	var v struct {
		TranscriptPath string `json:"transcript_path"`
	}
	if err := json.Unmarshal(b, &v); err != nil {
		slog.Warn("ignored hook body", "reason", "not JSON with a string transcript_path")
		return
	}
	if v.TranscriptPath == "" {
		return
	}
	resolved, reason := admitTranscriptPath(v.TranscriptPath, r.projects)
	if reason != "" {
		slog.Warn("ignored transcript path", "reason", reason)
		return
	}
	r.report(resolved)
}

func (r *transcriptReporter) report(path string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, cleared := r.cleared[path]; r.stopped || r.last == path || cleared {
		return
	}
	r.last = path
	r.sink.TranscriptPath(r.sessionID, path)
}

func (r *transcriptReporter) clearFromBody(body []byte) {
	var payload struct {
		Reason string `json:"reason"`
		Path   string `json:"transcript_path"`
	}
	if json.Unmarshal(body, &payload) != nil || payload.Reason != "clear" {
		return
	}
	path, reason := admitTranscriptPath(payload.Path, r.projects)
	if reason != "" {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.stopped || r.last != path {
		return
	}
	if r.cleared == nil {
		r.cleared = make(map[string]struct{})
	}
	r.cleared[path] = struct{}{}
	r.last = ""
	r.sink.TranscriptPath(r.sessionID, "")
}

// stop ends reports: once it returns, the sink is not called again.
func (r *transcriptReporter) stop() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.stopped = true
}

// ErrTranscriptRejected means a transcript path fails spec §4.6.
var ErrTranscriptRejected = errors.New("transcript path rejected")

// AdmitTranscript checks a transcript path saved earlier against spec §4.6
// again and returns its resolved path. The error wraps ErrTranscriptRejected
// and holds no part of p.
func AdmitTranscript(p string) (string, error) {
	resolved, reason := admitTranscriptPath(p, claudeProjectsDir())
	if reason != "" {
		return "", fmt.Errorf("%w: %s", ErrTranscriptRejected, reason)
	}
	return resolved, nil
}

// admitTranscriptPath checks p against spec §4.6 and returns its resolved
// path. On rejection it returns a reason that holds no part of p.
func admitTranscriptPath(p, projects string) (resolved, reason string) {
	if !filepath.IsAbs(p) || filepath.Clean(p) != p {
		return "", "not a clean absolute path"
	}
	if filepath.Ext(p) != ".jsonl" {
		return "", "not a .jsonl file"
	}
	if projects == "" {
		return "", "claude config dir unknown"
	}
	root, err := filepath.EvalSymlinks(projects)
	if err != nil {
		return "", "claude projects dir unavailable"
	}
	resolved, reason = resolveTranscript(p)
	if reason != "" {
		return "", reason
	}
	if !within(root, resolved) {
		return "", "outside claude projects dir"
	}
	return resolved, ""
}

// resolveTranscript resolves symlinks in p. The file may not exist yet; if
// it does, it must be a regular file.
func resolveTranscript(p string) (resolved, reason string) {
	dir, err := filepath.EvalSymlinks(filepath.Dir(p))
	if err != nil {
		return "", "parent dir unavailable"
	}
	resolved = filepath.Join(dir, filepath.Base(p))
	_, err = os.Lstat(resolved)
	if errors.Is(err, fs.ErrNotExist) {
		return resolved, ""
	}
	if err != nil {
		return "", "file unavailable"
	}
	if resolved, err = filepath.EvalSymlinks(resolved); err != nil {
		return "", "file unavailable"
	}
	info, err := os.Stat(resolved)
	if err != nil || !info.Mode().IsRegular() {
		return "", "not a regular file"
	}
	return resolved, ""
}

// within reports whether path is strictly below root.
func within(root, path string) bool {
	rel, err := filepath.Rel(root, path)
	return err == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}
