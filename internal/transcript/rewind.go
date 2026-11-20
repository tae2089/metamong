package transcript

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
)

const maxRewindBytes = 16 << 20

type rewindRow struct {
	UUID          string `json:"uuid"`
	Parent        string `json:"parentUuid"`        //nolint:tagliatelle // Claude transcript key
	LogicalParent string `json:"logicalParentUuid"` //nolint:tagliatelle // Claude transcript key
	Sidechain     bool   `json:"isSidechain"`       //nolint:tagliatelle // Claude transcript key
	ParentTool    string `json:"parent_tool_use_id"`
}

// CopyThrough copies the selected answer and its ancestors into another Claude session.
func CopyThrough(dst io.Writer, src io.Reader, message, sessionID string) error {
	id, _, ok := strings.Cut(message, ":")
	if !ok || id == "" || sessionID == "" {
		return errors.New("invalid conversation checkpoint")
	}
	rows, err := rewindChain(src, id, message)
	if err != nil {
		return err
	}
	if !completeToolCalls(rows) {
		return errors.New("checkpoint contains an incomplete tool call")
	}
	encoder := json.NewEncoder(dst)
	encodedID, err := json.Marshal(sessionID)
	if err != nil {
		return fmt.Errorf("encode checkpoint session ID: %w", err)
	}
	for _, raw := range rows {
		var row map[string]json.RawMessage
		if err := json.Unmarshal(raw, &row); err != nil {
			return fmt.Errorf("read checkpoint record: %w", err)
		}
		row["sessionId"] = encodedID
		if err := encoder.Encode(row); err != nil {
			return fmt.Errorf("write checkpoint record: %w", err)
		}
	}
	return nil
}

func completeToolCalls(rows [][]byte) bool {
	pending := make(map[string]struct{})
	for _, raw := range rows {
		var row entry
		if json.Unmarshal(raw, &row) != nil || (row.Type != RoleUser && row.Type != RoleAssistant) {
			continue
		}
		var blocks []block
		if json.Unmarshal(row.Message.Content, &blocks) != nil {
			continue
		}
		for _, b := range blocks {
			switch b.Type {
			case "tool_use":
				pending[b.ID] = struct{}{}
			case "tool_result":
				if _, ok := pending[b.ToolUseID]; !ok {
					return false
				}
				delete(pending, b.ToolUseID)
			}
		}
	}
	return len(pending) == 0
}

func rewindChain(src io.Reader, id, message string) ([][]byte, error) {
	type entry struct {
		line   []byte
		parent string
	}
	entries := make(map[string]entry)
	var anchor []byte
	reader := &io.LimitedReader{R: src, N: maxRewindBytes + 1}
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(nil, maxLine)
	for scanner.Scan() {
		var row rewindRow
		if err := json.Unmarshal(scanner.Bytes(), &row); err != nil || row.UUID == "" || row.Sidechain || row.ParentTool != "" {
			continue
		}
		parent := row.Parent
		if parent == "" {
			parent = row.LogicalParent
		}
		entries[row.UUID] = entry{line: slices.Clone(scanner.Bytes()), parent: parent}
		if row.UUID == id {
			anchor = entries[id].line
			break
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, fmt.Errorf("read checkpoint transcript: %w", err)
	}
	selected, err := rewindAnswer(anchor, message)
	if err != nil {
		return nil, err
	}
	entries[id] = entry{line: selected, parent: entries[id].parent}
	var chain [][]byte
	for id != "" {
		record, ok := entries[id]
		if !ok {
			return nil, errors.New("checkpoint ancestry is incomplete")
		}
		delete(entries, id)
		chain = append(chain, record.line)
		id = record.parent
	}
	slices.Reverse(chain)
	return chain, nil
}

func rewindAnswer(raw []byte, id string) ([]byte, error) {
	unavailable := errors.New("checkpoint answer is unavailable")
	var row entry
	if json.Unmarshal(raw, &row) != nil || row.Type != RoleAssistant || row.IsMeta {
		return nil, unavailable
	}
	var blocks []block
	if json.Unmarshal(row.Message.Content, &blocks) != nil || slices.ContainsFunc(blocks, func(b block) bool {
		return b.Type == "tool_use"
	}) {
		return nil, unavailable
	}
	for i, b := range blocks {
		if messageID(row.UUID, i) == id && b.Type == "text" && strings.TrimSpace(b.Text) != "" {
			if i == len(blocks)-1 {
				return raw, nil
			}
			return trimAnswerContent(raw, i+1)
		}
	}
	return nil, unavailable
}

func trimAnswerContent(raw []byte, count int) ([]byte, error) {
	var row, message map[string]json.RawMessage
	var content []json.RawMessage
	if json.Unmarshal(raw, &row) != nil || json.Unmarshal(row["message"], &message) != nil ||
		json.Unmarshal(message["content"], &content) != nil || len(content) < count {
		return nil, errors.New("read checkpoint answer blocks")
	}
	blocks, err := json.Marshal(content[:count])
	if err != nil {
		return nil, fmt.Errorf("encode checkpoint blocks: %w", err)
	}
	message["content"] = blocks
	row["message"], err = json.Marshal(message)
	if err != nil {
		return nil, fmt.Errorf("encode checkpoint answer: %w", err)
	}
	return json.Marshal(row)
}
