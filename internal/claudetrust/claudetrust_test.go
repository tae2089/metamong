package claudetrust_test

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/doodlincorp/metamong/internal/claudetrust"
)

// realDir returns a new directory with its symlinks resolved, because Claude
// keys projects by the real path (macOS TempDir lives under a /var symlink).
func realDir(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

func writeConfig(t *testing.T, body string) string {
	t.Helper()
	file := filepath.Join(t.TempDir(), ".claude.json")
	if err := os.WriteFile(file, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return file
}

func projectsJSON(t *testing.T, entries map[string]any) string {
	t.Helper()
	data, err := json.Marshal(map[string]any{"projects": entries})
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func trusted(t *testing.T, file, dir string) bool {
	t.Helper()
	ok, err := claudetrust.Trusted(file, dir)
	if err != nil {
		t.Fatal(err)
	}
	return ok
}

func TestTrustedReadsTheEntryOfTheFolder(t *testing.T) {
	dir := realDir(t)
	cases := map[string]struct {
		body string
		want bool
	}{
		"accepted":       {projectsJSON(t, map[string]any{dir: map[string]any{"hasTrustDialogAccepted": true}}), true},
		"not accepted":   {projectsJSON(t, map[string]any{dir: map[string]any{"hasTrustDialogAccepted": false}}), false},
		"string true":    {projectsJSON(t, map[string]any{dir: map[string]any{"hasTrustDialogAccepted": "true"}}), false},
		"no entry":       {projectsJSON(t, map[string]any{"/elsewhere": map[string]any{"hasTrustDialogAccepted": true}}), false},
		"no projects":    {`{"numStartups": 3}`, false},
		"entry not obj":  {projectsJSON(t, map[string]any{dir: true}), false},
		"parent trusted": {projectsJSON(t, map[string]any{filepath.Dir(dir): map[string]any{"hasTrustDialogAccepted": true}}), true},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			if got := trusted(t, writeConfig(t, tc.body), dir); got != tc.want {
				t.Fatalf("Trusted = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestTrustedResolvesASymlinkedFolder(t *testing.T) {
	dir := realDir(t)
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(dir, link); err != nil {
		t.Fatal(err)
	}
	file := writeConfig(t, projectsJSON(t, map[string]any{dir: map[string]any{"hasTrustDialogAccepted": true}}))
	if !trusted(t, file, link) {
		t.Fatal("Trusted = false through a symlink, want true")
	}
}

func TestTrustedIsFalseWithoutAFile(t *testing.T) {
	if trusted(t, filepath.Join(t.TempDir(), ".claude.json"), realDir(t)) {
		t.Fatal("Trusted = true without a config file")
	}
}

func TestTrustedRejectsAnInvalidFile(t *testing.T) {
	cases := map[string]string{
		"not json":        `{`,
		"array":           `[]`,
		"null":            `null`,
		"projects array":  `{"projects": []}`,
		"projects string": `{"projects": "x"}`,
		"too large":       `{"x":"` + strings.Repeat("a", 64<<20) + `"}`,
	}
	for name, body := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := claudetrust.Trusted(writeConfig(t, body), realDir(t))
			if !errors.Is(err, claudetrust.ErrInvalidConfig) {
				t.Fatalf("err = %v, want ErrInvalidConfig", err)
			}
		})
	}
}

func readJSON(t *testing.T, file string) map[string]any {
	t.Helper()
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestTrustKeepsOtherKeysAndEntries(t *testing.T) {
	dir := realDir(t)
	file := writeConfig(t, `{"numStartups": 7, "oauthAccount": {"x": "<b>&"}, "projects": {"/other": {"allowedTools": ["a"]}, "`+dir+`": {"history": [1], "hasTrustDialogAccepted": false}}}`)
	if err := claudetrust.Trust(file, dir); err != nil {
		t.Fatal(err)
	}
	if !trusted(t, file, dir) {
		t.Fatal("Trusted = false after Trust")
	}
	got := readJSON(t, file)
	if got["numStartups"] != float64(7) {
		t.Errorf("numStartups = %v, want 7", got["numStartups"])
	}
	if acct, _ := got["oauthAccount"].(map[string]any); acct["x"] != "<b>&" {
		t.Errorf("oauthAccount = %v, want unchanged", got["oauthAccount"])
	}
	projects := got["projects"].(map[string]any)
	if other, _ := projects["/other"].(map[string]any); other == nil || other["allowedTools"] == nil {
		t.Errorf("/other = %v, want unchanged", projects["/other"])
	}
	if entry, _ := projects[dir].(map[string]any); entry["history"] == nil {
		t.Errorf("entry = %v, want history kept", entry)
	}
}

func TestTrustCreatesAMissingFileWithPrivateMode(t *testing.T) {
	dir := realDir(t)
	file := filepath.Join(t.TempDir(), "sub", ".claude.json")
	if err := claudetrust.Trust(file, dir); err != nil {
		t.Fatal(err)
	}
	if !trusted(t, file, dir) {
		t.Fatal("Trusted = false after Trust")
	}
	info, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Fatalf("mode = %v, want 0600", mode)
	}
}

func TestTrustKeepsTheModeOfAnExistingFile(t *testing.T) {
	dir := realDir(t)
	file := writeConfig(t, `{}`)
	if err := os.Chmod(file, 0o640); err != nil {
		t.Fatal(err)
	}
	if err := claudetrust.Trust(file, dir); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	if mode := info.Mode().Perm(); mode != 0o640 {
		t.Fatalf("mode = %v, want 0640", mode)
	}
}

func TestTrustWritesTheTargetOfASymlinkedFile(t *testing.T) {
	dir := realDir(t)
	target := writeConfig(t, `{"numStartups": 1}`)
	link := filepath.Join(t.TempDir(), ".claude.json")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	if err := claudetrust.Trust(link, dir); err != nil {
		t.Fatal(err)
	}
	info, err := os.Lstat(link)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode()&os.ModeSymlink == 0 {
		t.Fatal("link was replaced by a regular file")
	}
	if !trusted(t, target, dir) {
		t.Fatal("target not trusted after Trust through the link")
	}
}

func TestTrustLeavesAnInvalidFileAlone(t *testing.T) {
	body := `{"projects": []}`
	file := writeConfig(t, body)
	err := claudetrust.Trust(file, realDir(t))
	if !errors.Is(err, claudetrust.ErrInvalidConfig) {
		t.Fatalf("err = %v, want ErrInvalidConfig", err)
	}
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != body {
		t.Fatalf("file = %q, want unchanged", data)
	}
}

func TestConfigFileFollowsClaudeEnvironment(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	t.Setenv("CLAUDE_CODE_CUSTOM_OAUTH_URL", "")
	assertConfigFile(t, filepath.Join(home, ".claude.json"))

	cfg := t.TempDir()
	t.Setenv("CLAUDE_CONFIG_DIR", cfg)
	assertConfigFile(t, filepath.Join(cfg, ".claude.json"))

	t.Setenv("CLAUDE_CODE_CUSTOM_OAUTH_URL", "https://example.invalid")
	assertConfigFile(t, filepath.Join(cfg, ".claude-custom-oauth.json"))
}

func assertConfigFile(t *testing.T, want string) {
	t.Helper()
	got, err := claudetrust.ConfigFile()
	if err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("ConfigFile = %q, want %q", got, want)
	}
}

func TestTrustRejectsAnUnreadableFile(t *testing.T) {
	file := writeConfig(t, `{}`)
	if err := os.Chmod(file, 0); err != nil {
		t.Fatal(err)
	}
	err := claudetrust.Trust(file, realDir(t))
	if !errors.Is(err, claudetrust.ErrInvalidConfig) {
		t.Fatalf("err = %v, want ErrInvalidConfig", err)
	}
}

func TestTrustKeepsHTMLCharactersInOtherEntries(t *testing.T) {
	dir := realDir(t)
	file := writeConfig(t, `{"projects": {"/other": {"note": "a<b&c"}}}`)
	if err := claudetrust.Trust(file, dir); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), `"a<b&c"`) {
		t.Fatalf("file = %s, want a<b&c unescaped", data)
	}
}
