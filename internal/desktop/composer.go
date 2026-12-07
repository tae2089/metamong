package desktop

import (
	"io/fs"
	"os"
	"path"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/tae2089/metamong/internal/uierr"
)

// SearchFiles returns relative regular file names inside the session work
// directory matching query for `@` file mentions.
func (s *SessionService) SearchFiles(sessionID, query string) ([]string, error) {
	if _, err := s.c.lookup(sessionID); err != nil {
		return nil, err
	}
	if utf8.RuneCountInString(query) > 240 {
		return nil, nil
	}
	workDir, _ := s.c.processEnv()
	root, err := os.OpenRoot(workDir)
	if err != nil {
		return nil, uierr.New("session_files_unavailable", "cannot open the session folder")
	}
	defer root.Close()
	files, err := collectMentionFiles(root.FS(), strings.ToLower(query))
	if err != nil {
		return nil, uierr.New("session_files_unavailable", "cannot read the session file list")
	}
	return files, nil
}

func collectMentionFiles(fsys fs.FS, query string) ([]string, error) {
	var files []string
	visited := 0
	err := fs.WalkDir(fsys, ".", func(file string, entry fs.DirEntry, err error) error {
		if err != nil {
			if os.IsPermission(err) {
				return nil
			}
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
		if entry.Type().IsRegular() && isSafeMentionPath(file) && strings.Contains(strings.ToLower(file), query) {
			files = append(files, file)
		}
		return nil
	})
	return files, err
}

func isSafeMentionPath(file string) bool {
	if !utf8.ValidString(file) {
		return false
	}
	n := utf8.RuneCountInString(file)
	if n == 0 || n > 240 {
		return false
	}
	for _, r := range file {
		if unicode.IsControl(r) || unicode.IsSpace(r) || r == '@' {
			return false
		}
	}
	return !slices.Contains(strings.Split(file, "/"), "..")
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
