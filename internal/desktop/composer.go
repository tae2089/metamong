package desktop

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"gopkg.in/yaml.v3"

	"github.com/doodlincorp/metamong/internal/uierr"
)

// ComposerCommand is a locally discovered Claude command or skill.
type ComposerCommand struct {
	Name        string `json:"name"`
	Kind        string `json:"kind"`
	Description string `json:"description,omitempty"`
}

const (
	maxCommandScan      = 4096
	maxComposerCommands = 256
)

var (
	commandName   = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,79}$`)
	fileReference = regexp.MustCompile(`^[a-zA-Z0-9_./-]{1,240}$`)
)

// SearchFiles returns relative names suitable for a Claude file mention.
func (s *SessionService) SearchFiles(sessionID, query string) ([]string, error) {
	if _, err := s.c.running(sessionID); err != nil {
		return nil, err
	}
	if len(query) > 240 {
		return nil, nil
	}
	query = strings.ToLower(query)
	var files []string
	visited := 0
	root, err := os.OpenRoot(s.c.dir)
	if err != nil {
		return nil, uierr.New("session_files_unavailable", "cannot open the session folder")
	}
	defer root.Close()
	err = fs.WalkDir(root.FS(), ".", func(file string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		visited++
		if visited > 4096 || len(files) == 30 {
			return fs.SkipAll
		}
		if file == "." {
			return nil
		}
		if excludeReference(entry.Name()) {
			if entry.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if entry.Type().IsRegular() && fileReference.MatchString(file) && strings.Contains(strings.ToLower(file), query) {
			files = append(files, file)
		}
		return nil
	})
	if err != nil {
		return nil, uierr.New("session_files_unavailable", "cannot read the session file list")
	}
	return files, nil
}

func excludeReference(name string) bool {
	name = strings.ToLower(name)
	switch path.Ext(name) {
	case ".pem", ".key", ".env", ".p12", ".pfx", ".kdbx":
		return true
	}
	return strings.HasPrefix(name, ".") || strings.Contains(name, "secret") ||
		strings.Contains(name, "credential") || name == "node_modules"
}

// CommandCatalog returns composer candidates from the session's configured Claude folders.
func (s *SessionService) CommandCatalog(sessionID string) ([]ComposerCommand, error) {
	if _, err := s.c.running(sessionID); err != nil {
		return nil, err
	}
	config := os.Getenv("CLAUDE_CONFIG_DIR")
	if config == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, fmt.Errorf("resolve Claude config directory: %w", err)
		}
		config = filepath.Join(home, ".claude")
	}
	dirs := []string{config}
	project := filepath.Join(s.c.dir, ".claude")
	if info, err := os.Lstat(project); err == nil && info.IsDir() && filepath.Clean(config) != project {
		dirs = append(dirs, project)
	}
	var commands []ComposerCommand
	for _, dir := range dirs {
		found, err := discoverComposerCommands(dir)
		if err != nil {
			return nil, err
		}
		commands = append(commands, found...)
	}
	counts := make(map[string]int)
	for _, command := range commands {
		counts[strings.ToLower(command.Name)]++
	}
	commands = slices.DeleteFunc(commands, func(command ComposerCommand) bool {
		return counts[strings.ToLower(command.Name)] > 1
	})
	slices.SortFunc(commands, func(a, b ComposerCommand) int { return strings.Compare(a.Name, b.Name) })
	return commands, nil
}

func discoverComposerCommands(dir string) ([]ComposerCommand, error) {
	root, err := os.OpenRoot(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, uierr.New("commands_unavailable", "cannot open the command folder")
	}
	defer root.Close()
	var commands []ComposerCommand
	visited := 0
	for _, folder := range []string{"skills", "commands"} {
		err = fs.WalkDir(root.FS(), folder, func(file string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			visited++
			if visited > maxCommandScan || len(commands) >= maxComposerCommands {
				// The menu shows a bounded list; a huge folder must not stall it.
				slog.Debug("composer command scan stopped at its limit", "visited", visited, "commands", len(commands))
				return fs.SkipAll
			}
			if entry.IsDir() && skipCommandFolder(folder, file, entry.Name()) {
				return fs.SkipDir
			}
			if command, ok := composerCommand(root, folder, file, entry); ok {
				commands = append(commands, command)
			}
			return nil
		})
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return nil, uierr.New("commands_unavailable", "cannot read the command list")
		}
	}
	return commands, nil
}

func skipCommandFolder(folder, file, name string) bool {
	return strings.HasPrefix(name, ".") || (folder == "skills" && strings.Count(file, "/") > 1)
}

func composerCommand(root *os.Root, folder, file string, entry fs.DirEntry) (ComposerCommand, bool) {
	if !entry.Type().IsRegular() || path.Ext(file) != ".md" {
		return ComposerCommand{}, false
	}
	kind, name := "command", strings.TrimSuffix(path.Base(file), ".md")
	if folder == "skills" {
		if path.Base(file) != "SKILL.md" || strings.Count(file, "/") != 2 {
			return ComposerCommand{}, false
		}
		kind, name = "skill", path.Base(path.Dir(file))
	}
	if !commandName.MatchString(name) {
		return ComposerCommand{}, false
	}
	return readComposerCommand(root, file, name, kind)
}

func readComposerCommand(root *os.Root, file, name, kind string) (ComposerCommand, bool) {
	// An unreadable or malformed file only hides that one menu entry, so it
	// is skipped and logged at Debug instead of failing the whole list.
	f, err := root.Open(file)
	if err != nil {
		slog.Debug("cannot open composer command file", "kind", kind, "name", name, "error", err)
		return ComposerCommand{}, false
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, 16384))
	if err != nil {
		slog.Debug("cannot read composer command file", "kind", kind, "name", name, "error", err)
		return ComposerCommand{}, false
	}
	var meta struct {
		Name          string `yaml:"name"`
		Description   string `yaml:"description"`
		UserInvocable *bool  `yaml:"user-invocable"` //nolint:tagliatelle // Claude Code key
	}
	raw = bytes.ReplaceAll(raw, []byte("\r\n"), []byte("\n"))
	if rest, ok := bytes.CutPrefix(raw, []byte("---\n")); ok {
		header, _, found := bytes.Cut(rest, []byte("\n---"))
		if !found || yaml.Unmarshal(header, &meta) != nil {
			slog.Debug("skipping composer command with invalid front matter", "kind", kind, "name", name)
			return ComposerCommand{}, false
		}
	}
	if meta.UserInvocable != nil && !*meta.UserInvocable {
		return ComposerCommand{}, false
	}
	if kind == "skill" && meta.Name != "" {
		if !commandName.MatchString(meta.Name) {
			return ComposerCommand{}, false
		}
		name = meta.Name
	}
	description := []rune(strings.Join(strings.Fields(meta.Description), " "))
	return ComposerCommand{Name: name, Kind: kind, Description: string(description[:min(len(description), 240)])}, true
}
