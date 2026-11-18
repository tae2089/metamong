package session

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"

	"github.com/doodlincorp/metamong/internal/mcpserver"
)

// TokenEnv is the environment variable that carries the MCP token to the
// agent. The MCP config file refers to it as ${METAMONG_MCP_TOKEN}.
const TokenEnv = "METAMONG_MCP_TOKEN" //nolint:gosec // G101: an env var name, not a credential

// mcpServerTimeoutMillis is the per-server tool timeout written to the MCP
// config. request_input returns "timeout" before it (spec §5.2).
const mcpServerTimeoutMillis = 3_600_000

// ErrAgentNotFound is returned when the agent executable cannot be found.
var ErrAgentNotFound = errors.New("agent executable not found")

// MCPConfig returns the --mcp-config JSON that points the agent at the
// Metamong MCP server at url. It holds only a reference to TokenEnv, never
// the token value.
func MCPConfig(url string) ([]byte, error) {
	type server struct {
		Type    string            `json:"type"`
		URL     string            `json:"url"`
		Headers map[string]string `json:"headers"`
		Timeout int               `json:"timeout"`
	}
	cfg := map[string]map[string]server{
		"mcpServers": {
			mcpserver.ServerName: {
				Type:    "http",
				URL:     url,
				Headers: map[string]string{"Authorization": "Bearer ${" + TokenEnv + "}"},
				Timeout: mcpServerTimeoutMillis,
			},
		},
	}
	b, err := json.Marshal(cfg)
	if err != nil {
		return nil, fmt.Errorf("encode mcp config: %w", err)
	}
	return b, nil
}

// Tool names as the agent sees them: "mcp__<server>__<tool>". The PreToolUse
// hook matches requestInputTool to report that the agent waits for a form.
const (
	renderUITool     = "mcp__" + mcpserver.ServerName + "__render_ui"
	requestInputTool = "mcp__" + mcpserver.ServerName + "__request_input"
)

// LaunchConfig is what an AgentLauncher needs to build the agent command.
type LaunchConfig struct {
	// MCPConfigPath is the temporary MCP config file.
	MCPConfigPath string
	// SettingsPath is the temporary hook settings file.
	SettingsPath string
	// Token is the MCP token. Pass it only through the TokenEnv variable.
	Token string
	// Dir is the agent's working directory. Empty means the app's directory.
	Dir string
	// Resume is the conversation to resume. Empty starts a new one
	// (spec §4.7).
	Resume string
}

// AgentLauncher builds the command that starts the agent. The session runs
// the command inside a PTY, so the command must be interactive.
type AgentLauncher interface {
	Command(c LaunchConfig) (*exec.Cmd, error)
}

// ClaudeCode launches Claude Code interactive with the Metamong tools
// allowed (spec §4.2).
type ClaudeCode struct {
	// Path is the claude executable. Empty means "claude" looked up in PATH.
	Path string
}

// Command returns the claude command. It never adds a headless flag.
func (c ClaudeCode) Command(lc LaunchConfig) (*exec.Cmd, error) {
	name := c.Path
	if name == "" {
		name = "claude"
	}
	path, err := exec.LookPath(name)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrAgentNotFound, err)
	}
	// --allowedTools takes every following positional argument as a tool
	// name, so it stays last.
	// The session stops the agent by signal to its process group (spec
	// §4.3), not by context.
	args := []string{"--mcp-config", lc.MCPConfigPath, "--settings", lc.SettingsPath}
	if lc.Resume != "" {
		args = append(args, "--resume", lc.Resume)
	}
	args = append(args, "--allowedTools", renderUITool, requestInputTool)
	//nolint:gosec // G204: path comes from LookPath; args are a list, no shell
	cmd := exec.CommandContext(context.Background(), path, args...)
	cmd.Dir = lc.Dir
	cmd.Env = childEnv(os.Environ(), map[string]string{
		TokenEnv:                             lc.Token,
		"CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT":  "0",
		"CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS": "0",
		"TERM":                               "xterm-256color",
	})
	return cmd, nil
}

// childEnv returns base without the keys in set, followed by set.
func childEnv(base []string, set map[string]string) []string {
	env := make([]string, 0, len(base)+len(set))
	for _, kv := range base {
		k, _, _ := strings.Cut(kv, "=")
		if _, ok := set[k]; !ok {
			env = append(env, kv)
		}
	}
	for k, v := range set {
		env = append(env, k+"="+v)
	}
	return env
}
