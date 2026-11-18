// Package workdir prepares the agent's working directory, ~/.metamong
// (spec §4.2, D19).
package workdir

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
)

// ErrUnsafe means the directory is not safe to run the agent in.
var ErrUnsafe = errors.New("unsafe agent working directory")

// settingsFiles can change the agent's MCP servers or hooks in every
// session, so Prepare reports them (spec §4.2).
var settingsFiles = []string{
	".mcp.json",
	filepath.Join(".claude", "settings.json"),
	filepath.Join(".claude", "settings.local.json"),
}

// Default returns ~/.metamong.
func Default() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("find home directory: %w", err)
	}
	return filepath.Join(home, ".metamong"), nil
}

// Prepare creates dir with mode 0700 if it is missing and checks it without
// following a symbolic link. It returns ErrUnsafe when dir is a symbolic
// link, is not a directory, is owned by another user, or is writable by
// group or others. The warnings are the settings files found in dir, as
// paths relative to dir. They are never nil. Prepare never removes them.
func Prepare(dir string) ([]string, error) {
	if err := os.Mkdir(dir, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
		return nil, fmt.Errorf("create agent working directory: %w", err)
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return nil, fmt.Errorf("check agent working directory: %w", err)
	}
	if reason := unsafeReason(info); reason != "" {
		return nil, fmt.Errorf("%w: %s", ErrUnsafe, reason)
	}
	warnings := []string{}
	for _, rel := range settingsFiles {
		_, err := os.Lstat(filepath.Join(dir, rel))
		switch {
		case err == nil:
			warnings = append(warnings, rel)
		case !errors.Is(err, fs.ErrNotExist) && !errors.Is(err, syscall.ENOTDIR):
			return nil, fmt.Errorf("check settings file %s: %w", rel, err)
		}
	}
	return warnings, nil
}

func unsafeReason(info fs.FileInfo) string {
	switch {
	case info.Mode()&fs.ModeSymlink != 0:
		return "is a symbolic link"
	case !info.IsDir():
		return "is not a directory"
	case info.Mode().Perm()&0o022 != 0:
		return "is writable by group or others"
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || int(st.Uid) != os.Getuid() {
		return "is not owned by the current user"
	}
	return ""
}
