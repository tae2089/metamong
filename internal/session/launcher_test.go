package session_test

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/doodlincorp/metamong/internal/session"
)

func TestMCPConfig_PointsAtServerWithTokenReference(t *testing.T) {
	raw, err := session.MCPConfig("http://127.0.0.1:4321/mcp")
	if err != nil {
		t.Fatalf("MCPConfig() error = %v", err)
	}

	var got, want any
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatalf("MCPConfig() is not JSON: %v", err)
	}
	if err := json.Unmarshal([]byte(`{"mcpServers":{"metamong":{
		"type":"http",
		"url":"http://127.0.0.1:4321/mcp",
		"headers":{"Authorization":"Bearer ${METAMONG_MCP_TOKEN}"},
		"timeout":3600000}}}`), &want); err != nil {
		t.Fatal(err)
	}
	gb, _ := json.Marshal(got)
	wb, _ := json.Marshal(want)
	if string(gb) != string(wb) {
		t.Errorf("MCPConfig() got = %s, want %s", gb, wb)
	}
}

// fakeClaude writes an executable named claude into a temp dir and returns
// its path. It is never run.
func fakeClaude(t *testing.T) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "claude")
	// Like a real claude with no MCP server named metamong.
	script := "#!/bin/sh\nif [ \"$1\" = mcp ]; then echo 'No MCP server named \"metamong\".' >&2; exit 1; fi\nexit 0\n"
	if err := os.WriteFile(p, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	return p
}

// claudeWithMCPServer is a fake claude whose MCP configuration, seen from
// dir, has a server named metamong.
func claudeWithMCPServer(t *testing.T, dir string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "claude")
	script := "#!/bin/sh\nif [ \"$1 $2 $3\" = 'mcp get metamong' ] && [ \"$(pwd -P)\" = '" + dir + "' ]; then\n" +
		"echo 'metamong:'; echo '  Scope: User config'; exit 0\nfi\n" +
		"if [ \"$1\" = mcp ]; then echo 'No MCP server named \"metamong\".' >&2; exit 1; fi\nexit 0\n"
	if err := os.WriteFile(p, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestClaudeCode_Command_RefusesTakenMCPServerName(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}

	_, err = session.ClaudeCode{Path: claudeWithMCPServer(t, dir)}.Command(session.LaunchConfig{
		MCPConfigPath: "/tmp/c.json",
		SettingsPath:  "/tmp/h.json",
		Dir:           dir,
	})
	if !errors.Is(err, session.ErrMCPServerNameTaken) {
		t.Fatalf("Command() error = %v, want ErrMCPServerNameTaken", err)
	}
}

func TestClaudeCode_Command_StartsWhenNameCheckFails(t *testing.T) {
	p := filepath.Join(t.TempDir(), "claude")
	if err := os.WriteFile(p, []byte("#!/bin/sh\nif [ \"$1\" = mcp ]; then echo 'unknown command' >&2; exit 2; fi\nexit 0\n"), 0o700); err != nil {
		t.Fatal(err)
	}

	if _, err := (session.ClaudeCode{Path: p}).Command(session.LaunchConfig{MCPConfigPath: "/tmp/c.json", SettingsPath: "/tmp/h.json"}); err != nil {
		t.Fatalf("Command() error = %v, want start despite a failed name check", err)
	}
}

func TestClaudeCode_Command_RunsInteractiveWithMetamongTools(t *testing.T) {
	path := fakeClaude(t)
	dir := t.TempDir()

	cmd, err := session.ClaudeCode{Path: path}.Command(session.LaunchConfig{
		MCPConfigPath: "/tmp/metamong-mcp.json",
		SettingsPath:  "/tmp/metamong-hooks.json",
		Token:         "secret-token",
		Dir:           dir,
	})
	if err != nil {
		t.Fatalf("Command() error = %v", err)
	}

	if cmd.Path != path {
		t.Errorf("Command() path = %q, want %q", cmd.Path, path)
	}
	wantArgs := []string{
		path,
		"--mcp-config", "/tmp/metamong-mcp.json",
		"--settings", "/tmp/metamong-hooks.json",
		"--allowedTools", "mcp__metamong__render_ui", "mcp__metamong__request_input",
	}
	if !slices.Equal(cmd.Args, wantArgs) {
		t.Errorf("Command() args = %q, want %q", cmd.Args, wantArgs)
	}
	for _, a := range cmd.Args {
		if a == "-p" || a == "--print" || strings.HasPrefix(a, "--print=") {
			t.Errorf("Command() args = %q include headless flag %q (spec D15)", cmd.Args, a)
		}
		if strings.Contains(a, "secret-token") {
			t.Errorf("Command() args = %q include the token", cmd.Args)
		}
	}
	if cmd.Dir != dir {
		t.Errorf("Command() dir = %q, want %q", cmd.Dir, dir)
	}
}

func TestClaudeCode_Command_UsesModelAlias(t *testing.T) {
	launcher := session.ClaudeCode{Path: fakeClaude(t)}
	cmd, err := launcher.Command(session.LaunchConfig{Model: "haiku"})
	if err != nil {
		t.Fatal(err)
	}
	i := slices.Index(cmd.Args, "--model")
	if i < 0 || i+1 >= len(cmd.Args) || cmd.Args[i+1] != "haiku" {
		t.Fatal("selected model was not passed to Claude")
	}
	if _, err := launcher.Command(session.LaunchConfig{Model: "--print"}); err == nil {
		t.Fatal("non-model argument was accepted")
	}
}

func TestClaudeCode_Command_ResumeComesBeforeAllowedTools(t *testing.T) {
	path := fakeClaude(t)
	cmd, err := session.ClaudeCode{Path: path}.Command(session.LaunchConfig{
		MCPConfigPath: "/tmp/c.json",
		SettingsPath:  "/tmp/h.json",
		Resume:        "0b6f2c8e-1d2a-4f3b-9c4d-5e6f7a8b9c0d",
	})
	if err != nil {
		t.Fatalf("Command() error = %v", err)
	}
	wantArgs := []string{
		path,
		"--mcp-config", "/tmp/c.json",
		"--settings", "/tmp/h.json",
		"--resume", "0b6f2c8e-1d2a-4f3b-9c4d-5e6f7a8b9c0d",
		"--allowedTools", "mcp__metamong__render_ui", "mcp__metamong__request_input",
	}
	if !slices.Equal(cmd.Args, wantArgs) {
		t.Errorf("Command() args = %q, want %q", cmd.Args, wantArgs)
	}
}

func TestClaudeCode_Command_AddsAttachmentDirBeforeAllowedTools(t *testing.T) {
	path := fakeClaude(t)
	cmd, err := session.ClaudeCode{Path: path}.Command(session.LaunchConfig{
		MCPConfigPath: "/tmp/c.json",
		SettingsPath:  "/tmp/h.json",
		AddDir:        "/tmp/metamong-attachments/s1",
	})
	if err != nil {
		t.Fatalf("Command() error = %v", err)
	}
	wantArgs := []string{
		path,
		"--mcp-config", "/tmp/c.json",
		"--settings", "/tmp/h.json",
		"--add-dir", "/tmp/metamong-attachments/s1",
		"--allowedTools", "mcp__metamong__render_ui", "mcp__metamong__request_input",
	}
	if !slices.Equal(cmd.Args, wantArgs) {
		t.Errorf("Command() args = %q, want %q", cmd.Args, wantArgs)
	}
}

func TestClaudeCode_Command_SetsChildEnvOnce(t *testing.T) {
	t.Setenv("METAMONG_MCP_TOKEN", "stale")
	t.Setenv("TERM", "xterm-ghostty")
	t.Setenv("METAMONG_TEST_INHERITED", "kept")

	cmd, err := session.ClaudeCode{Path: fakeClaude(t)}.Command(session.LaunchConfig{
		MCPConfigPath: "/tmp/c.json",
		Token:         "fresh-token",
	})
	if err != nil {
		t.Fatalf("Command() error = %v", err)
	}

	want := map[string]string{
		"METAMONG_MCP_TOKEN":                 "fresh-token",
		"CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT":  "0",
		"CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS": "0",
		"TERM":                               "xterm-256color",
		"METAMONG_TEST_INHERITED":            "kept",
	}
	for key, val := range want {
		var got []string
		for _, kv := range cmd.Env {
			if k, v, _ := strings.Cut(kv, "="); k == key {
				got = append(got, v)
			}
		}
		if len(got) != 1 || got[0] != val {
			t.Errorf("Command() env %s = %q, want exactly [%q]", key, got, val)
		}
	}
}

func TestClaudeCode_Command_MissingBinary(t *testing.T) {
	_, err := session.ClaudeCode{Path: filepath.Join(t.TempDir(), "no-claude")}.Command(session.LaunchConfig{})
	if !errors.Is(err, session.ErrAgentNotFound) {
		t.Errorf("Command() error = %v, want ErrAgentNotFound", err)
	}
}
