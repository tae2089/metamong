package session

import (
	"encoding/json"
	"log/slog"
	"maps"
	"sync"
	"time"

	"github.com/doodlincorp/metamong/internal/workdir"
)

// maxPendingBashSnapshots bounds the snapshots kept for Bash calls that have
// not reported PostToolUse yet. The oldest one is dropped first.
const maxPendingBashSnapshots = 8

type bashChangeSink interface {
	AgentBashChanges(sessionID, toolUseID string, paths []string)
}

type bashChanges struct {
	dir     string
	mu      sync.Mutex
	pending map[string]bashSnapshot
}

type bashSnapshot struct {
	files      workdir.ChangeSnapshot
	captured   time.Time
	transcript string
}

func (r *statusReporter) reportBashChanges(event string, body []byte) {
	switch event {
	case "PreBash", "PostToolUse", "PostToolUseFailure", "SessionEnd":
	default:
		return
	}
	sink, ok := r.sink.(bashChangeSink)
	if !ok {
		return
	}
	paths := r.bash.observe(event, body)
	if len(paths) == 0 {
		return
	}
	var call struct {
		ID string `json:"tool_use_id"`
	}
	if json.Unmarshal(body, &call) == nil {
		sink.AgentBashChanges(r.sessionID, call.ID, paths)
	}
}

func (b *bashChanges) observe(event string, body []byte) []string {
	var call struct {
		Name   string `json:"tool_name"`
		ID     string `json:"tool_use_id"`
		Path   string `json:"transcript_path"`
		Reason string `json:"reason"`
	}
	if b.dir == "" || json.Unmarshal(body, &call) != nil {
		return nil
	}
	if event == "SessionEnd" {
		if call.Reason == "clear" && call.Path != "" {
			b.mu.Lock()
			maps.DeleteFunc(b.pending, func(_ string, snapshot bashSnapshot) bool { return snapshot.transcript == call.Path })
			b.mu.Unlock()
		}
		return nil
	}
	if call.Name != "Bash" || call.ID == "" || len(call.ID) > 128 {
		return nil
	}
	if event == "PreBash" {
		b.capture(call.ID, call.Path)
		return nil
	}
	b.mu.Lock()
	before, ok := b.pending[call.ID]
	if ok && before.transcript == call.Path {
		delete(b.pending, call.ID)
	}
	b.mu.Unlock()
	if !ok || before.transcript != call.Path {
		return nil
	}
	// The capture walks the work folder, so it runs without the lock (docs/concurrency.md).
	after, err := workdir.CaptureChanges(b.dir)
	if err != nil {
		slog.Debug("cannot capture Bash changes after the tool ran", "error", err)
		return nil
	}
	return before.files.ChangedPaths(after)
}

func (b *bashChanges) capture(id, transcript string) {
	b.mu.Lock()
	_, exists := b.pending[id]
	b.mu.Unlock()
	if exists {
		return
	}
	snapshot, err := workdir.CaptureChanges(b.dir)
	if err != nil {
		slog.Debug("cannot capture Bash changes before the tool ran", "error", err)
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.pending == nil {
		b.pending = make(map[string]bashSnapshot)
	}
	if _, exists := b.pending[id]; exists {
		return
	}
	if len(b.pending) >= maxPendingBashSnapshots {
		oldest := id
		now := time.Now()
		for key, previous := range b.pending {
			if oldest == id || previous.captured.Before(now) {
				oldest, now = key, previous.captured
			}
		}
		delete(b.pending, oldest)
	}
	b.pending[id] = bashSnapshot{files: snapshot, captured: time.Now(), transcript: transcript}
}
