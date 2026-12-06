package desktop

import (
	"io/fs"
	"os"
	"path"
	"regexp"
	"strings"

	"github.com/tae2089/metamong/internal/uierr"
)

var fileReference = regexp.MustCompile(`^[a-zA-Z0-9_./-]{1,240}$`)

// SearchFiles returns relative regular file names inside the session work
// directory matching query for `@` file mentions.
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
