package mod

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/tae2089/metamong/internal/surface"
	"github.com/tae2089/metamong/internal/uierr"
)

const (
	// MinIntervalSeconds is the shortest allowed polling interval.
	MinIntervalSeconds = 1
	// DefaultIntervalSeconds is used when interval_seconds is omitted.
	DefaultIntervalSeconds = 10
	// MaxIntervalSeconds is the longest allowed polling interval (1 hour).
	MaxIntervalSeconds = 3600
	maxModFileBytes    = 2 << 20
)

var validModID = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)

// Mod defines one declarative auto-refreshing canvas widget.
type Mod struct {
	ID              string          `json:"id"`
	Title           string          `json:"title"`
	Kind            surface.Kind    `json:"kind"`
	Template        json.RawMessage `json:"template"`
	Operation       string          `json:"operation"`
	Arguments       map[string]any  `json:"arguments,omitempty"`
	DataPath        string          `json:"data_path,omitempty"`
	IntervalSeconds int             `json:"interval_seconds"`
	Approved        bool            `json:"approved"`
	Enabled         bool            `json:"enabled"`
	CreatedAt       time.Time       `json:"created_at"`
}

// SurfaceID returns the deterministic canvas surface_id used by this mod.
func (m Mod) SurfaceID() string {
	return "mod_" + m.ID
}

// Validate checks mod fields before saving or running.
func (m Mod) Validate() error {
	if !validModID.MatchString(m.ID) {
		return uierr.New("mod_invalid_id", "mod id must be 1-64 lowercase letters, digits, '-' or '_'")
	}
	if m.Kind != surface.KindA2UI && m.Kind != surface.KindVegaLite {
		return uierr.New("mod_invalid_kind", "mod kind must be a2ui or vega-lite")
	}
	if len(m.Template) == 0 {
		return uierr.New("mod_invalid_template", "mod template is required")
	}
	if strings.TrimSpace(m.Operation) == "" {
		return uierr.New("mod_invalid_operation", "mod operation is required")
	}
	if m.IntervalSeconds < MinIntervalSeconds || m.IntervalSeconds > MaxIntervalSeconds {
		return uierr.New("mod_invalid_interval", fmt.Sprintf("interval must be between %d and %d seconds", MinIntervalSeconds, MaxIntervalSeconds))
	}
	return nil
}

// DefaultDir returns <user config dir>/metamong/mods.
func DefaultDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("find user config directory: %w", err)
	}
	return filepath.Join(base, "metamong", "mods"), nil
}

type fileStore struct {
	dir string
}

func openFileStore(dir string) (*fileStore, error) {
	if dir == "" {
		return &fileStore{}, nil
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("create mods directory: %w", err)
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return nil, fmt.Errorf("stat mods directory: %w", err)
	}
	if info.Mode()&fs.ModeSymlink != 0 || !info.IsDir() {
		return nil, errors.New("mods directory must be a real directory")
	}
	return &fileStore{dir: dir}, nil
}

func (s *fileStore) loadAll() []Mod {
	if s.dir == "" {
		return nil
	}
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		slog.Warn("read mods directory", "err", err)
		return nil
	}
	var out []Mod
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		path := filepath.Join(s.dir, e.Name())
		m, err := readModFile(path)
		if err != nil {
			slog.Warn("skip invalid mod file", "file", e.Name(), "err", err)
			continue
		}
		out = append(out, m)
	}
	slices.SortFunc(out, func(a, b Mod) int {
		if a.CreatedAt.Before(b.CreatedAt) {
			return -1
		}
		if a.CreatedAt.After(b.CreatedAt) {
			return 1
		}
		return strings.Compare(a.ID, b.ID)
	})
	return out
}

func readModFile(path string) (Mod, error) {
	info, err := os.Lstat(path)
	if err != nil || info.Mode()&fs.ModeSymlink != 0 || !info.Mode().IsRegular() || info.Size() > maxModFileBytes {
		return Mod{}, errors.New("invalid mod file")
	}
	//nolint:gosec // G304: path is joined from the app-controlled mods directory
	raw, err := os.ReadFile(path)
	if err != nil {
		return Mod{}, err
	}
	var m Mod
	if err := json.Unmarshal(raw, &m); err != nil {
		return Mod{}, err
	}
	if err := m.Validate(); err != nil {
		return Mod{}, err
	}
	return m, nil
}

func (s *fileStore) save(m Mod) error {
	if s.dir == "" {
		return nil
	}
	if err := m.Validate(); err != nil {
		return err
	}
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return fmt.Errorf("encode mod %s: %w", m.ID, err)
	}
	tmp, err := os.CreateTemp(s.dir, m.ID+".*.tmp")
	if err != nil {
		return fmt.Errorf("create temp mod file: %w", err)
	}
	tmpPath := tmp.Name()
	defer func() { _ = os.Remove(tmpPath) }()
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	dst := filepath.Join(s.dir, m.ID+".json")
	return os.Rename(tmpPath, dst)
}

func (s *fileStore) remove(id string) error {
	if s.dir == "" || !validModID.MatchString(id) {
		return nil
	}
	err := os.Remove(filepath.Join(s.dir, id+".json"))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}
