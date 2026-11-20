package desktop

import (
	"crypto/sha256"
	"regexp"
	"strings"
	"time"

	"github.com/doodlincorp/metamong/internal/session"
	"github.com/doodlincorp/metamong/internal/uierr"
)

// promptReceiptTimeout is how long a tracked chat message waits for Claude's
// UserPromptSubmit hook before another tracked message may be sent.
const promptReceiptTimeout = 10 * time.Second

// promptReceiptID limits client receipt IDs to short ASCII tokens.
var promptReceiptID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,79}$`)

type promptReceipt struct {
	id       string
	digest   [sha256.Size]byte
	deadline time.Time
}

// SendTracked submits a chat message and associates a client ID with a matching Claude hook.
func (s *SessionService) SendTracked(sessionID, text, receiptID string) error {
	if !promptReceiptID.MatchString(receiptID) {
		return uierr.New("invalid_request", "invalid message receipt ID")
	}
	return s.send(sessionID, text, receiptID)
}

func (c *Controller) expectPrompt(id string, sess *session.Session, text, receiptID string) (*promptReceipt, error) {
	if receiptID == "" {
		return nil, nil
	}
	now := time.Now()
	receipt := &promptReceipt{id: receiptID, digest: promptDigest(text), deadline: now.Add(promptReceiptTimeout)}
	c.mu.Lock()
	defer c.mu.Unlock()
	if t := c.tabs[id]; t != nil && t.sess == sess {
		if pending := t.promptReceipt; pending != nil && now.Before(pending.deadline) {
			return nil, uierr.New("prompt_pending", "still checking whether Claude received the previous message")
		}
		t.promptReceipt = receipt
	}
	return receipt, nil
}

func (c *Controller) clearPrompt(id string, receipt *promptReceipt) {
	if receipt == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if t := c.tabs[id]; t != nil && t.promptReceipt == receipt {
		t.promptReceipt = nil
	}
}

func promptDigest(text string) [sha256.Size]byte {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	return sha256.Sum256([]byte(strings.TrimSpace(text)))
}

func (s sinks) AgentSubmittedPrompt(_, text, promptID string) {
	sum := promptDigest(text)
	unwrapped := promptDigest(unwrapClaudePaste(text))
	c, t := s.c, s.t
	c.mu.Lock()
	receipt := t.promptReceipt
	if t.closed || !t.live || t.gen != s.gen || receipt == nil || time.Now().After(receipt.deadline) ||
		(receipt.digest != sum && receipt.digest != unwrapped) {
		c.mu.Unlock()
		return
	}
	t.receivedPromptID = receipt.id
	t.claudePromptID = promptID
	t.promptReceipt = nil
	c.mu.Unlock()
	c.publish(t)
}

func (s sinks) AgentCompletedPrompt(_, promptID string, failed bool) {
	c, t := s.c, s.t
	c.mu.Lock()
	if t.closed || !t.live || t.gen != s.gen || t.claudePromptID != promptID {
		c.mu.Unlock()
		return
	}
	t.completedPromptID = t.receivedPromptID
	t.completedPromptFailed = failed
	t.claudePromptID = ""
	c.mu.Unlock()
	c.publish(t)
}

var pastedContentStart = regexp.MustCompile(`^<pasted_content id="([a-zA-Z0-9_-]{1,80})">$`)

func unwrapClaudePaste(text string) string {
	normalized := strings.ReplaceAll(text, "\r\n", "\n")
	first, rest, found := strings.Cut(normalized, "\n")
	if !found {
		return text
	}
	opening := pastedContentStart.FindStringSubmatch(first)
	if opening == nil {
		return text
	}
	end := "\n</pasted_content id=\"" + opening[1] + "\">"
	if content, ok := strings.CutSuffix(rest, end); ok {
		return content
	}
	return text
}
