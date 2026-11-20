package desktop

import (
	"slices"

	"github.com/doodlincorp/metamong/internal/transcript"
)

const bashChangeHistoryLimit = 256

type bashChangeHistory struct {
	paths map[string][]string
	order []string
}

func (h *bashChangeHistory) record(id string, paths []string) {
	if h.paths == nil {
		h.paths = make(map[string][]string)
	}
	if _, exists := h.paths[id]; !exists {
		if len(h.order) == bashChangeHistoryLimit {
			delete(h.paths, h.order[0])
			copy(h.order, h.order[1:])
			h.order = h.order[:len(h.order)-1]
		}
		h.order = append(h.order, id)
	}
	h.paths[id] = paths
}

func (s sinks) AgentBashChanges(_, toolUseID string, paths []string) {
	c, t := s.c, s.t
	c.mu.Lock()
	if t.closed || !t.live || t.gen != s.gen {
		c.mu.Unlock()
		return
	}
	paths = slices.Clone(paths[:min(len(paths), 100)])
	t.bashChanges.record(toolUseID, paths)
	var updated []transcript.Message
	for i := range t.messages {
		if t.messages[i].ToolUseID == toolUseID && t.messages[i].Completed {
			t.messages[i].ChangedPaths = paths
			updated = append(updated, t.messages[i])
		}
	}
	c.mu.Unlock()
	if len(updated) > 0 {
		c.emit.Emit(EventChatMessages, ChatMessages{SessionID: t.id, Messages: updated})
	}
}
