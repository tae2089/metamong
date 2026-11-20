// Package claudetrust reads and records whether Claude Code trusts a folder,
// in Claude's user config file (spec §4.2.3). It imports no other internal
// package.
package claudetrust

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
)

// maxConfigBytes bounds the config file that Trusted and Trust read.
const maxConfigBytes = 64 << 20

// trustKey is the project entry key Claude Code 2.1.329 reads for trust.
const trustKey = "hasTrustDialogAccepted"

// ErrInvalidConfig means the config file cannot be read, is too large, is not
// a JSON object, or has a projects value that is not an object.
var ErrInvalidConfig = errors.New("invalid Claude config")

// ConfigFile returns the path of Claude Code's user config file, the way
// Claude Code 2.1.329 finds it.
func ConfigFile() (string, error) {
	dir := os.Getenv("CLAUDE_CONFIG_DIR")
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", fmt.Errorf("find Claude config: %w", err)
		}
		dir = home
	}
	name := ".claude.json"
	if os.Getenv("CLAUDE_CODE_CUSTOM_OAUTH_URL") != "" {
		name = ".claude-custom-oauth.json"
	}
	return filepath.Join(dir, name), nil
}

// Trusted reports whether file trusts dir or a parent of dir. A missing file
// trusts nothing.
func Trusted(file, dir string) (bool, error) {
	workDir, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return false, fmt.Errorf("resolve work folder: %w", err)
	}
	_, projects, err := load(file)
	if err != nil {
		return false, err
	}
	for p := workDir; ; p = filepath.Dir(p) {
		if accepted(projects[p]) {
			return true, nil
		}
		if filepath.Dir(p) == p {
			return false, nil
		}
	}
}

// Trust records in file that dir is trusted. It changes only the trust key
// of the entry for dir, creates the file with mode 0600 when missing, and
// writes the target of a symlinked file. An invalid file is left alone.
func Trust(file, dir string) error {
	workDir, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return fmt.Errorf("resolve work folder: %w", err)
	}
	target, err := filepath.EvalSymlinks(file)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		target = file
	case err != nil:
		return fmt.Errorf("%w: resolve: %w", ErrInvalidConfig, err)
	}
	top, projects, err := load(target)
	if err != nil {
		return err
	}
	var entry map[string]json.RawMessage
	if err := json.Unmarshal(projects[workDir], &entry); err != nil || entry == nil {
		entry = map[string]json.RawMessage{}
	}
	entry[trustKey] = json.RawMessage("true")
	if projects[workDir], err = encode(entry); err != nil {
		return err
	}
	if top["projects"], err = encode(projects); err != nil {
		return err
	}
	data, err := encode(top)
	if err != nil {
		return err
	}
	var buf bytes.Buffer
	if err := json.Indent(&buf, data, "", "  "); err != nil {
		return fmt.Errorf("encode Claude config: %w", err)
	}
	buf.WriteByte('\n')
	return save(target, buf.Bytes())
}

// encode marshals v without escaping <, > and &, so the strings Claude wrote
// keep their bytes.
func encode(v any) (json.RawMessage, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, fmt.Errorf("encode Claude config: %w", err)
	}
	return bytes.TrimRight(buf.Bytes(), "\n"), nil
}

// accepted reports whether a project entry has the trust key set to true.
func accepted(raw json.RawMessage) bool {
	var entry map[string]json.RawMessage
	if json.Unmarshal(raw, &entry) != nil {
		return false
	}
	var ok bool
	return json.Unmarshal(entry[trustKey], &ok) == nil && ok
}

// load reads the top-level object and its projects. A missing file is empty.
func load(file string) (top, projects map[string]json.RawMessage, err error) {
	//nolint:gosec // G304: the app supplies Claude's config path, never the WebView.
	f, err := os.Open(file)
	if errors.Is(err, fs.ErrNotExist) {
		return map[string]json.RawMessage{}, map[string]json.RawMessage{}, nil
	}
	if err != nil {
		return nil, nil, fmt.Errorf("%w: open: %w", ErrInvalidConfig, err)
	}
	defer func() { _ = f.Close() }() // Read only; the data is already checked.
	data, err := io.ReadAll(io.LimitReader(f, maxConfigBytes+1))
	if err != nil {
		return nil, nil, fmt.Errorf("%w: read: %w", ErrInvalidConfig, err)
	}
	if len(data) > maxConfigBytes {
		return nil, nil, fmt.Errorf("%w: larger than %d bytes", ErrInvalidConfig, maxConfigBytes)
	}
	if err := json.Unmarshal(data, &top); err != nil {
		return nil, nil, fmt.Errorf("%w: %w", ErrInvalidConfig, err)
	}
	if top == nil {
		return nil, nil, fmt.Errorf("%w: not a JSON object", ErrInvalidConfig)
	}
	raw, ok := top["projects"]
	if !ok {
		return top, map[string]json.RawMessage{}, nil
	}
	if err := json.Unmarshal(raw, &projects); err != nil {
		return nil, nil, fmt.Errorf("%w: projects: %w", ErrInvalidConfig, err)
	}
	if projects == nil {
		return nil, nil, fmt.Errorf("%w: projects is not a JSON object", ErrInvalidConfig)
	}
	return top, projects, nil
}

// save replaces file in one rename, keeping its mode, so a crash leaves the
// old or the new config.
func save(file string, data []byte) error {
	mode := fs.FileMode(0o600)
	if info, err := os.Stat(file); err == nil {
		mode = info.Mode().Perm()
	} else if !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("stat Claude config: %w", err)
	}
	dir := filepath.Dir(file)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create Claude config directory: %w", err)
	}
	tmp, err := os.CreateTemp(dir, filepath.Base(file)+".metamong-*")
	if err != nil {
		return fmt.Errorf("create Claude config: %w", err)
	}
	defer func() { _ = os.Remove(tmp.Name()) }() // Gone after the rename.
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close() // The write error is the one to report.
		return fmt.Errorf("write Claude config: %w", err)
	}
	if err := tmp.Chmod(mode); err != nil {
		_ = tmp.Close() // The chmod error is the one to report.
		return fmt.Errorf("write Claude config: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("write Claude config: %w", err)
	}
	if err := os.Rename(tmp.Name(), file); err != nil {
		return fmt.Errorf("save Claude config: %w", err)
	}
	return nil
}
