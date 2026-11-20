package desktop

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/doodlincorp/metamong/internal/uierr"
)

// MaxAttachmentBytes is the largest file SaveAttachment stores (spec §4.6).
const MaxAttachmentBytes = 20 << 20

// MaxSessionAttachments and MaxSessionAttachmentBytes bound the files one
// session keeps, so the WebView cannot fill the disk (spec §4.6).
const (
	MaxSessionAttachments     = 100
	MaxSessionAttachmentBytes = 100 << 20
)

// maxAttachmentName bounds the kept part of the original file name.
const maxAttachmentName = 80

// SaveAttachment stores data as a new file in the session's attachment
// folder and returns its absolute path, which the chat appends to the
// message so Claude can read it (spec §4.6). Only safe characters of the
// last element of name are kept, and no existing file is overwritten.
func (s *SessionService) SaveAttachment(sessionID, name string, data []byte) (string, error) {
	if _, err := s.c.lookup(sessionID); err != nil {
		return "", err
	}
	if len(data) > MaxAttachmentBytes {
		return "", uierr.New("attachment_too_large", fmt.Sprintf("files over %d MiB cannot be attached", MaxAttachmentBytes>>20))
	}
	dir, err := s.c.attachmentDir(sessionID)
	if err != nil {
		return "", err
	}
	if dir == "" {
		return "", uierr.New("attachments_unavailable", "attachments are not available")
	}
	prefix := make([]byte, 4)
	if _, err := rand.Read(prefix); err != nil {
		return "", fmt.Errorf("attachment name: %w", err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return "", fmt.Errorf("open attachment folder: %w", err)
	}
	defer root.Close()
	if err := checkSessionLimit(root, len(data)); err != nil {
		return "", err
	}
	file := hex.EncodeToString(prefix) + "-" + attachmentName(name)
	f, err := root.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return "", fmt.Errorf("create attachment: %w", err)
	}
	_, werr := f.Write(data)
	if err := errors.Join(werr, f.Close()); err != nil {
		_ = root.Remove(file) // best effort; the write error is returned
		return "", fmt.Errorf("write attachment: %w", err)
	}
	// A close that ran meanwhile already removed the folder; the save
	// recreated it, so remove it again.
	if _, err := s.c.lookup(sessionID); err != nil {
		s.c.removeAttachments(sessionID)
		return "", err
	}
	return filepath.Join(dir, file), nil
}

// checkSessionLimit refuses a file of size bytes when the session folder
// would pass MaxSessionAttachments or MaxSessionAttachmentBytes.
func checkSessionLimit(root *os.Root, size int) error {
	dir, err := root.Open(".")
	if err != nil {
		return fmt.Errorf("read attachment folder: %w", err)
	}
	defer dir.Close()
	entries, err := dir.ReadDir(-1)
	if err != nil {
		return fmt.Errorf("read attachment folder: %w", err)
	}
	total := int64(size)
	for _, e := range entries {
		info, err := e.Info()
		if err != nil {
			return fmt.Errorf("read attachment folder: %w", err)
		}
		total += info.Size()
	}
	if len(entries) >= MaxSessionAttachments || total > MaxSessionAttachmentBytes {
		return uierr.New("attachment_limit", fmt.Sprintf("a session keeps at most %d files and %d MiB of attachments", MaxSessionAttachments, MaxSessionAttachmentBytes>>20))
	}
	return nil
}

// attachmentName keeps letters, digits, '.', '-' and '_' of the last path
// element of name.
func attachmentName(name string) string {
	name = filepath.Base(strings.ReplaceAll(name, "\\", "/"))
	var b strings.Builder
	for _, r := range name {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r) || r == '.' || r == '-' || r == '_':
			b.WriteRune(r)
		case unicode.IsSpace(r):
			b.WriteRune('_')
		}
	}
	out := strings.TrimLeft(b.String(), ".")
	if r := []rune(out); len(r) > maxAttachmentName {
		out = string(r[len(r)-maxAttachmentName:])
	}
	if out == "" {
		return "attachment"
	}
	return out
}

// attachmentDir creates the attachment folder of a session and returns its
// path, or "" when attachments are off.
func (c *Controller) attachmentDir(sessionID string) (string, error) {
	if c.attachments == "" {
		return "", nil
	}
	if !savedIDPattern.MatchString(sessionID) {
		return "", fmt.Errorf("attachment folder: bad session id")
	}
	dir := filepath.Join(c.attachments, sessionID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", fmt.Errorf("create attachment folder: %w", err)
	}
	return dir, nil
}

// removeAttachments deletes the attachment folder of a closed session.
func (c *Controller) removeAttachments(sessionID string) {
	if c.attachments == "" || !savedIDPattern.MatchString(sessionID) {
		return
	}
	if err := os.RemoveAll(filepath.Join(c.attachments, sessionID)); err != nil {
		slog.Warn("remove attachments failed", "session_id", sessionID, "error", err)
	}
}
