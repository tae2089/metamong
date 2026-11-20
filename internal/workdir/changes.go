package workdir

import (
	"errors"
	"io/fs"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

type fileStamp struct {
	size     int64
	modified time.Time
	mode     fs.FileMode
}

// ChangeSnapshot records metadata without reading file contents.
type ChangeSnapshot struct {
	files map[string]fileStamp
}

// CaptureChanges records regular, visible files beneath the workspace root.
func CaptureChanges(dir string) (ChangeSnapshot, error) {
	files := make(map[string]fileStamp)
	visited := 0
	err := filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		visited++
		if visited > 4096 {
			return errors.New("workspace exceeds change tracking limit")
		}
		if path == dir {
			return nil
		}
		if strings.HasPrefix(entry.Name(), ".") {
			if entry.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if !entry.Type().IsRegular() {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		files[rel] = fileStamp{size: info.Size(), modified: info.ModTime(), mode: info.Mode()}
		return nil
	})
	if err != nil {
		return ChangeSnapshot{}, err
	}
	return ChangeSnapshot{files: files}, nil
}

// ChangedPaths returns sorted relative paths whose metadata differs.
func (s ChangeSnapshot) ChangedPaths(after ChangeSnapshot) []string {
	var paths []string
	for path, old := range s.files {
		if current, ok := after.files[path]; !ok || current != old {
			paths = append(paths, path)
		}
	}
	for path := range after.files {
		if _, ok := s.files[path]; !ok {
			paths = append(paths, path)
		}
	}
	slices.Sort(paths)
	return paths
}
