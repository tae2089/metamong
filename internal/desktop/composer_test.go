package desktop_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/tae2089/metamong/internal/desktop"
	"github.com/tae2089/metamong/internal/sessionstore"
)

type testSettings struct {
	workDir string
}

func (s testSettings) Defaults() (string, string, string, string) {
	return "", "", "", ""
}

func (s testSettings) WorkDir() string {
	return s.workDir
}

func (s testSettings) ExtraEnv() []string {
	return nil
}

func TestSearchFiles_UsesSettingsWorkDirAndRestoredSession(t *testing.T) {
	controllerDir := t.TempDir()
	workDir := t.TempDir()

	if err := os.WriteFile(filepath.Join(controllerDir, "in-controller.txt"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(workDir, "in-workdir.txt"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}

	ctrl := desktop.NewController(desktop.Config{
		Launcher: testLauncher{},
		Emitter:  newCaptureEmitter(),
		Dir:      controllerDir,
		Settings: testSettings{workDir: workDir},
	})
	defer func() { _ = ctrl.Close(context.Background()) }()

	sid := "0123456789abcdef0123456789abcdef"
	if err := ctrl.Restore([]sessionstore.Record{{
		SessionID: sid,
		Title:     "Restored Session",
		Created:   time.Now().UTC(),
	}}); err != nil {
		t.Fatalf("Restore: %v", err)
	}

	svc := ctrl.Sessions()

	files, err := svc.SearchFiles(sid, "")
	if err != nil {
		t.Fatalf("SearchFiles(restored): %v", err)
	}
	if !slices.Contains(files, "in-workdir.txt") {
		t.Fatalf("SearchFiles = %v, want in-workdir.txt", files)
	}
	if slices.Contains(files, "in-controller.txt") {
		t.Fatalf("SearchFiles = %v, should not include controllerDir files", files)
	}

	_, err = svc.SearchFiles("unknown-session-id", "")
	if !errors.Is(err, desktop.ErrUnknownSession) {
		t.Fatalf("SearchFiles(unknown) err = %v, want ErrUnknownSession", err)
	}
}

func TestSearchFiles_UnicodeAndExclusions(t *testing.T) {
	workDir := t.TempDir()

	write := func(rel string) {
		t.Helper()
		full := filepath.Join(workDir, rel)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	write("보고서.md")
	write("docs/설계안.txt")
	write(".env")
	write("secret.txt")
	write("node_modules/pkg/index.js")
	write("has space.txt")
	write("mention@file.txt")

	ctrl := desktop.NewController(desktop.Config{
		Launcher: testLauncher{},
		Emitter:  newCaptureEmitter(),
		Dir:      t.TempDir(),
		Settings: testSettings{workDir: workDir},
	})
	defer func() { _ = ctrl.Close(context.Background()) }()

	sid := "0123456789abcdef0123456789abcdef"
	if err := ctrl.Restore([]sessionstore.Record{{
		SessionID: sid,
		Title:     "Restored Session",
		Created:   time.Now().UTC(),
	}}); err != nil {
		t.Fatalf("Restore: %v", err)
	}

	svc := ctrl.Sessions()

	files, err := svc.SearchFiles(sid, "보고서")
	if err != nil {
		t.Fatalf("SearchFiles(보고서): %v", err)
	}
	if !slices.Equal(files, []string{"보고서.md"}) {
		t.Fatalf("SearchFiles(보고서) = %v, want [보고서.md]", files)
	}

	all, err := svc.SearchFiles(sid, "")
	if err != nil {
		t.Fatalf("SearchFiles(all): %v", err)
	}
	for _, want := range []string{"보고서.md", "docs/설계안.txt"} {
		if !slices.Contains(all, want) {
			t.Fatalf("SearchFiles(all) = %v, missing %q", all, want)
		}
	}
	for _, forbidden := range []string{".env", "secret.txt", "node_modules/pkg/index.js", "has space.txt", "mention@file.txt"} {
		if slices.Contains(all, forbidden) {
			t.Fatalf("SearchFiles(all) = %v, should exclude %q", all, forbidden)
		}
	}
}
