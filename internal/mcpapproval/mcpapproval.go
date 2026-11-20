// Package mcpapproval reads the MCP servers of the agent's .mcp.json and
// keeps the user's decision for each (spec §4.2.2). It imports no other
// internal package.
package mcpapproval

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"sync"
)

// maxConfigBytes bounds the .mcp.json that ProjectServers reads.
const maxConfigBytes = 1 << 20

var (
	// ErrInvalidConfig means .mcp.json is too large, is not a JSON object, or
	// has an mcpServers value that is not an object.
	ErrInvalidConfig = errors.New("invalid .mcp.json")
	// ErrInvalidApprovals means the stored decisions cannot be read as JSON.
	ErrInvalidApprovals = errors.New("invalid MCP approvals file")
)

// ProjectServers returns the servers of dir/.mcp.json, each name mapped to
// the fingerprint of its config: the SHA-256 of the compacted config JSON. A
// missing file or mcpServers key has none.
func ProjectServers(dir string) (map[string]string, error) {
	//nolint:gosec // G304: the app supplies the agent working directory, never the WebView.
	f, err := os.Open(filepath.Join(dir, ".mcp.json"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("open .mcp.json: %w", err)
	}
	defer func() { _ = f.Close() }() // Read only; the data is already checked.
	data, err := io.ReadAll(io.LimitReader(f, maxConfigBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read .mcp.json: %w", err)
	}
	if len(data) > maxConfigBytes {
		return nil, fmt.Errorf("%w: larger than %d bytes", ErrInvalidConfig, maxConfigBytes)
	}
	var top map[string]json.RawMessage
	if err := json.Unmarshal(data, &top); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrInvalidConfig, err)
	}
	if top == nil {
		return nil, fmt.Errorf("%w: not a JSON object", ErrInvalidConfig)
	}
	var servers map[string]json.RawMessage
	if raw, ok := top["mcpServers"]; ok {
		if err := json.Unmarshal(raw, &servers); err != nil {
			return nil, fmt.Errorf("%w: mcpServers: %w", ErrInvalidConfig, err)
		}
	}
	out := make(map[string]string, len(servers))
	for name, raw := range servers {
		var compact bytes.Buffer
		if err := json.Compact(&compact, raw); err != nil {
			return nil, fmt.Errorf("%w: server %q: %w", ErrInvalidConfig, name, err)
		}
		sum := sha256.Sum256(compact.Bytes())
		out[name] = hex.EncodeToString(sum[:])
	}
	return out, nil
}

// Split is the decision state of a list of servers. Each list is sorted.
type Split struct {
	Enabled  []string
	Disabled []string
	// Pending has the servers without a decision.
	Pending []string
}

// Store keeps decisions in one JSON file. It is safe for concurrent use.
type Store struct {
	path string
	mu   sync.Mutex
}

// Open returns a store backed by path. The file and its directory are
// created on the first Decide.
func Open(path string) *Store { return &Store{path: path} }

// decision is one stored decision, bound to the config it was made for.
type decision struct {
	Enabled     bool   `json:"enabled"`
	Fingerprint string `json:"fingerprint"`
}

// Split sorts servers, names mapped to config fingerprints, by their stored
// decision. A decision made for another fingerprint does not count.
func (s *Store) Split(servers map[string]string) (Split, error) {
	s.mu.Lock()
	decided, err := s.load()
	s.mu.Unlock()
	if err != nil {
		return Split{}, err
	}
	var out Split
	for _, name := range slices.Sorted(maps.Keys(servers)) {
		d, ok := decided[name]
		switch {
		case !ok || d.Fingerprint != servers[name]:
			out.Pending = append(out.Pending, name)
		case d.Enabled:
			out.Enabled = append(out.Enabled, name)
		default:
			out.Disabled = append(out.Disabled, name)
		}
	}
	return out, nil
}

// Decide stores whether the server name may run while its config has
// fingerprint.
func (s *Store) Decide(name, fingerprint string, enabled bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	decided, err := s.load()
	if err != nil {
		return err
	}
	decided[name] = decision{Enabled: enabled, Fingerprint: fingerprint}
	return s.save(decided)
}

func (s *Store) load() (map[string]decision, error) {
	data, err := os.ReadFile(s.path)
	if errors.Is(err, fs.ErrNotExist) {
		return map[string]decision{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read MCP approvals: %w", err)
	}
	var file struct {
		Servers map[string]decision `json:"servers"`
	}
	if err := json.Unmarshal(data, &file); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrInvalidApprovals, err)
	}
	if file.Servers == nil {
		file.Servers = map[string]decision{}
	}
	return file.Servers, nil
}

// save replaces the file in one rename, so a crash leaves the old or the new
// decisions.
func (s *Store) save(decided map[string]decision) error {
	data, err := json.Marshal(map[string]any{"servers": decided})
	if err != nil {
		return fmt.Errorf("encode MCP approvals: %w", err)
	}
	dir := filepath.Dir(s.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create MCP approvals directory: %w", err)
	}
	tmp, err := os.CreateTemp(dir, ".mcp-approvals-*")
	if err != nil {
		return fmt.Errorf("create MCP approvals: %w", err)
	}
	defer func() { _ = os.Remove(tmp.Name()) }() // Gone after the rename.
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close() // The write error is the one to report.
		return fmt.Errorf("write MCP approvals: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("write MCP approvals: %w", err)
	}
	if err := os.Rename(tmp.Name(), s.path); err != nil {
		return fmt.Errorf("save MCP approvals: %w", err)
	}
	return nil
}
