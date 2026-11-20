package session

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"strings"
	"time"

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

// ErrMCPServerNameTaken means the agent's own MCP configuration already has
// a server named like Metamong's (spec §6).
var ErrMCPServerNameTaken = errors.New("claude already has an MCP server named " + mcpserver.ServerName + "; rename or remove it")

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
	Fork   bool
	// Model overrides the default Claude model for this launch.
	Model string
	// Effort overrides Claude's reasoning level for this launch.
	Effort string
	// PermissionMode selects the initial mode for a resumed conversation.
	PermissionMode string
	// AddDir is a directory Claude may read without asking, such as the
	// session's attachment folder (spec §4.6). Empty adds none.
	AddDir string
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
	if err := checkMCPServerName(path, lc.Dir); err != nil {
		return nil, err
	}
	// --allowedTools takes every following positional argument as a tool
	// name, so it stays last.
	// The session stops the agent by signal to its process group (spec
	// §4.3), not by context.
	args := []string{"--mcp-config", lc.MCPConfigPath, "--settings", lc.SettingsPath}
	if lc.Model != "" {
		if !ValidModel(lc.Model) {
			return nil, fmt.Errorf("%w: unknown Claude model", ErrInvalidConfig)
		}
		args = append(args, "--model", lc.Model)
	}
	if lc.Resume != "" {
		args = append(args, "--resume", lc.Resume)
		if lc.Fork {
			args = append(args, "--fork-session")
		}
	}
	if lc.Effort != "" {
		if !ValidEffort(lc.Effort) {
			return nil, fmt.Errorf("%w: unknown Claude effort", ErrInvalidConfig)
		}
		args = append(args, "--effort", lc.Effort)
	}
	if lc.PermissionMode != "" {
		if !ValidPermissionMode(lc.PermissionMode) {
			return nil, fmt.Errorf("%w: unknown Claude permission mode", ErrInvalidConfig)
		}
		args = append(args, "--permission-mode", lc.PermissionMode)
	}
	if lc.AddDir != "" {
		args = append(args, "--add-dir", lc.AddDir)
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

// mcpNameCheckTimeout bounds "claude mcp get". A found server is health
// checked, which can take a while.
const mcpNameCheckTimeout = 15 * time.Second

// checkMCPServerName returns ErrMCPServerNameTaken when Claude, run from dir,
// already has an MCP server named mcpserver.ServerName (spec §6). When the
// check itself fails, it logs a warning and lets the session start.
func checkMCPServerName(path, dir string) error {
	ctx, cancel := context.WithTimeout(context.Background(), mcpNameCheckTimeout)
	defer cancel()
	cmd := claudeSubcommand(ctx, path, dir, "mcp", "get", mcpserver.ServerName)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	err := cmd.Run()
	switch {
	case err == nil:
		return ErrMCPServerNameTaken
	case strings.Contains(stderr.String(), `No MCP server named "`+mcpserver.ServerName+`"`):
		return nil
	default:
		// Only the error is logged; Claude's output can name the user's servers.
		slog.Warn("cannot check the MCP server name; starting anyway", "error", err)
		return nil
	}
}

// ValidModel reports whether model is a Claude model alias the launcher accepts.
func ValidModel(model string) bool {
	switch model {
	case "sonnet", "opus", "haiku":
		return true
	default:
		return false
	}
}

// ValidEffort reports whether effort is a Claude reasoning effort the launcher accepts.
func ValidEffort(effort string) bool {
	switch effort {
	case "low", "medium", "high", "xhigh", "max":
		return true
	default:
		return false
	}
}

// ValidPermissionMode reports whether mode is a Claude permission mode the launcher accepts.
func ValidPermissionMode(mode string) bool {
	switch mode {
	case "manual", "plan", "acceptEdits":
		return true
	default:
		return false
	}
}
