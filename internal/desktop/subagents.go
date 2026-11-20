package desktop

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/doodlincorp/metamong/internal/session"
	"github.com/doodlincorp/metamong/internal/transcript"
)

var subagentID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,80}$`)

// maxSubagents caps the subagent list. Older records past it are not listed
// (spec §4.6).
const maxSubagents = 256

func (s *SessionService) subagentRoot(sessionID string) (*os.Root, error) {
	c := s.c
	c.mu.Lock()
	t := c.tabs[sessionID]
	var parent string
	if t != nil {
		parent = t.lastTranscript
	}
	c.mu.Unlock()
	if parent == "" || resumeID(parent) == "" {
		return nil, errors.New("세션의 대화 기록을 확인할 수 없습니다")
	}
	parent, err := session.AdmitTranscript(parent)
	if err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(filepath.Dir(parent))
	if err != nil {
		return nil, errors.New("세션 기록 폴더를 열 수 없습니다")
	}
	defer root.Close()
	sessionRoot, err := openSubagentDirectory(root, resumeID(parent))
	if err != nil || sessionRoot == nil {
		return nil, err
	}
	defer sessionRoot.Close()
	return openSubagentDirectory(sessionRoot, "subagents")
}

func openSubagentDirectory(root *os.Root, name string) (*os.Root, error) {
	info, err := root.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil || !info.IsDir() {
		return nil, errors.New("하위 에이전트 기록 폴더를 확인할 수 없습니다")
	}
	child, err := root.OpenRoot(name)
	if err != nil {
		return nil, errors.New("하위 에이전트 기록 폴더를 열 수 없습니다")
	}
	opened, err := child.Stat(".")
	if err != nil || !os.SameFile(info, opened) {
		_ = child.Close()
		return nil, errors.New("하위 에이전트 기록 폴더가 변경됐습니다")
	}
	return child, nil
}

type subagentRecord struct {
	id       string
	modified time.Time
}

// subagentRecordOf returns the record for a regular "agent-<id>.jsonl" entry.
func subagentRecordOf(entry fs.DirEntry) (subagentRecord, bool) {
	tail, prefix := strings.CutPrefix(entry.Name(), "agent-")
	id, suffix := strings.CutSuffix(tail, ".jsonl")
	if !prefix || !suffix || !entry.Type().IsRegular() || !subagentID.MatchString(id) {
		return subagentRecord{}, false
	}
	info, err := entry.Info()
	if err != nil {
		return subagentRecord{}, false // removed while listing
	}
	return subagentRecord{id: id, modified: info.ModTime()}, true
}

// Subagents lists saved subagent conversations belonging to the session.
func (s *SessionService) Subagents(sessionID string) ([]string, error) {
	root, err := s.subagentRoot(sessionID)
	if err != nil || root == nil {
		return nil, err
	}
	defer root.Close()
	dir, err := root.Open(".")
	if err != nil {
		return nil, errors.New("하위 에이전트 목록을 열 수 없습니다")
	}
	defer dir.Close()
	var records []subagentRecord
	for {
		entries, err := dir.ReadDir(maxSubagents)
		for _, entry := range entries {
			if r, ok := subagentRecordOf(entry); ok {
				records = append(records, r)
			}
		}
		if errors.Is(err, io.EOF) || (err == nil && len(entries) == 0) {
			break
		}
		if err != nil {
			return nil, errors.New("하위 에이전트 목록을 읽을 수 없습니다")
		}
	}
	slices.SortFunc(records, func(a, b subagentRecord) int {
		if c := b.modified.Compare(a.modified); c != 0 {
			return c
		}
		return strings.Compare(a.id, b.id)
	})
	ids := make([]string, 0, min(len(records), maxSubagents))
	for _, r := range records[:min(len(records), maxSubagents)] {
		ids = append(ids, r.id)
	}
	return ids, nil
}

// SubagentMessages returns a bounded, read-only view of a subagent transcript.
func (s *SessionService) SubagentMessages(sessionID, id string) ([]transcript.Message, error) {
	if !subagentID.MatchString(id) {
		return nil, errors.New("하위 에이전트 ID가 올바르지 않습니다")
	}
	root, err := s.subagentRoot(sessionID)
	if err != nil {
		return nil, err
	}
	if root == nil {
		return nil, errors.New("하위 에이전트 기록이 없습니다")
	}
	defer root.Close()
	name := "agent-" + id + ".jsonl"
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() {
		return nil, errors.New("하위 에이전트 기록이 없습니다")
	}
	file, err := root.OpenFile(name, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, errors.New("하위 에이전트 기록을 열 수 없습니다")
	}
	defer file.Close()
	messages, err := transcript.Snapshot(file)
	if err != nil {
		return nil, errors.New("하위 에이전트 기록을 읽을 수 없습니다")
	}
	return messages, nil
}
