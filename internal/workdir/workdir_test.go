package workdir_test

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/doodlincorp/metamong/internal/workdir"
)

func TestPrepare_CreatesMissingDirPrivate(t *testing.T) {
	dir := filepath.Join(t.TempDir(), ".metamong")

	warnings, err := workdir.Prepare(dir)
	if err != nil {
		t.Fatalf("Prepare() error = %v", err)
	}
	if len(warnings) != 0 {
		t.Errorf("Prepare() warnings = %q, want none", warnings)
	}
	info, err := os.Lstat(dir)
	if err != nil {
		t.Fatal(err)
	}
	if !info.IsDir() || info.Mode().Perm() != 0o700 {
		t.Errorf("created %v, want a directory with mode 700", info.Mode())
	}
}

func TestPrepare_AcceptsExistingPrivateDir(t *testing.T) {
	dir := filepath.Join(t.TempDir(), ".metamong")
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := workdir.Prepare(dir); err != nil {
		t.Errorf("Prepare() error = %v, want nil for a dir others can only read", err)
	}
}

func TestPrepare_RefusesUnsafeDir(t *testing.T) {
	cases := map[string]func(t *testing.T, dir string){
		"symlink": func(t *testing.T, dir string) {
			t.Helper()
			target := t.TempDir()
			if err := os.Symlink(target, dir); err != nil {
				t.Fatal(err)
			}
		},
		"file": func(t *testing.T, dir string) {
			t.Helper()
			if err := os.WriteFile(dir, nil, 0o600); err != nil {
				t.Fatal(err)
			}
		},
		"group writable": func(t *testing.T, dir string) {
			t.Helper()
			mkdirMode(t, dir, 0o770)
		},
		"other writable": func(t *testing.T, dir string) {
			t.Helper()
			mkdirMode(t, dir, 0o703)
		},
	}
	for name, setup := range cases {
		t.Run(name, func(t *testing.T) {
			dir := filepath.Join(t.TempDir(), ".metamong")
			setup(t, dir)
			if _, err := workdir.Prepare(dir); !errors.Is(err, workdir.ErrUnsafe) {
				t.Errorf("Prepare() error = %v, want ErrUnsafe", err)
			}
		})
	}
}

func TestPrepare_RefusesDirOfAnotherUser(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root owns the system directories")
	}
	// /usr is owned by root and writable by no one else, so only its owner
	// makes it unsafe.
	const dir = "/usr"
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0o022 != 0 {
		t.Skipf("%s is not a root-owned private directory here: %v", dir, err)
	}
	if _, err := workdir.Prepare(dir); !errors.Is(err, workdir.ErrUnsafe) {
		t.Errorf("Prepare(%s) error = %v, want ErrUnsafe", dir, err)
	}
}

func TestPrepare_MissingParentFails(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "no-home", ".metamong")
	if _, err := workdir.Prepare(dir); err == nil {
		t.Error("Prepare() error = nil, want an error when the parent is missing")
	}
}

func TestPrepare_WarnsAboutProjectSettings(t *testing.T) {
	dir := filepath.Join(t.TempDir(), ".metamong")
	mkdirMode(t, dir, 0o700)
	if err := os.Mkdir(filepath.Join(dir, ".claude"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".mcp.json"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	// A dangling link still counts: existence is checked without following it.
	if err := os.Symlink(filepath.Join(dir, "missing"), filepath.Join(dir, ".claude", "settings.local.json")); err != nil {
		t.Fatal(err)
	}

	warnings, err := workdir.Prepare(dir)
	if err != nil {
		t.Fatalf("Prepare() error = %v", err)
	}
	want := []string{".mcp.json", filepath.Join(".claude", "settings.local.json")}
	if !slices.Equal(warnings, want) {
		t.Errorf("Prepare() warnings = %q, want %q", warnings, want)
	}
	if _, err := os.Lstat(filepath.Join(dir, ".mcp.json")); err != nil {
		t.Errorf("Prepare() removed .mcp.json: %v", err)
	}
}

func TestPrepare_WarningsAreNeverNil(t *testing.T) {
	warnings, err := workdir.Prepare(filepath.Join(t.TempDir(), ".metamong"))
	if err != nil {
		t.Fatal(err)
	}
	if warnings == nil {
		t.Error("Prepare() warnings = nil, want an empty slice (spec §4.5: empty array)")
	}
}

// mkdirMode makes dir with exactly mode, ignoring the umask.
func mkdirMode(t *testing.T, dir string, mode os.FileMode) {
	t.Helper()
	if err := os.Mkdir(dir, mode); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, mode); err != nil {
		t.Fatal(err)
	}
}
