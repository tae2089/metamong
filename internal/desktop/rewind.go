package desktop

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/doodlincorp/metamong/internal/session"
	"github.com/doodlincorp/metamong/internal/transcript"
	"github.com/doodlincorp/metamong/internal/uierr"
)

// ForkThrough starts a new tab containing the conversation through an assistant reply.
func (s *SessionService) ForkThrough(sessionID, messageID string) (string, error) {
	c := s.c
	c.mu.Lock()
	t := c.tabs[sessionID]
	if t == nil || t.closed || c.closed || !t.finishedResponding() {
		c.mu.Unlock()
		return "", uierr.New("rewind_busy", "conversation points open after the response ends")
	}
	source := t.lastTranscript
	c.mu.Unlock()
	if resumeID(source) == "" {
		return "", uierr.New("fork_unavailable", "no conversation record to fork")
	}
	checkpoint, err := copyCheckpoint(source, messageID)
	if err != nil {
		return "", err
	}
	id, err := c.newSession("", "", checkpoint)
	if err != nil {
		if cleanupErr := os.Remove(checkpoint); cleanupErr != nil {
			return "", errors.Join(err, fmt.Errorf("remove unused conversation checkpoint: %w", cleanupErr))
		}
	}
	return id, err
}

func copyCheckpoint(path, messageID string) (string, error) {
	source, err := session.AdmitTranscript(path)
	if err != nil {
		return "", fmt.Errorf("admit checkpoint transcript: %w", err)
	}
	input, err := os.Open(source) //nolint:gosec // AdmitTranscript resolved and verified the Claude projects path.
	if err != nil {
		return "", fmt.Errorf("open checkpoint transcript: %w", err)
	}
	defer input.Close()
	hex, err := randomHex(16)
	if err != nil {
		return "", fmt.Errorf("create checkpoint ID: %w", err)
	}
	id := hex[:8] + "-" + hex[8:12] + "-4" + hex[13:16] + "-8" + hex[17:20] + "-" + hex[20:]
	dir := filepath.Dir(source)
	output, err := os.CreateTemp(dir, ".metamong-checkpoint-*")
	if err != nil {
		return "", fmt.Errorf("create checkpoint transcript: %w", err)
	}
	defer os.Remove(output.Name())
	copyErr := transcript.CopyThrough(output, input, messageID, id)
	closeErr := output.Close()
	if err := errors.Join(copyErr, closeErr); err != nil {
		return "", fmt.Errorf("copy checkpoint transcript: %w", err)
	}
	destination := filepath.Join(dir, id+".jsonl")
	if err := os.Link(output.Name(), destination); err != nil {
		return "", fmt.Errorf("publish checkpoint transcript: %w", err)
	}
	return destination, nil
}
