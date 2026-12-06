// Package pisession manages the lifecycle of one Pi RPC agent session,
// including its embedded Metamong extension and local HTTP tool API server.
package pisession

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
)

// ErrAgentNotFound is returned when the pi executable cannot be found in PATH.
var ErrAgentNotFound = errors.New("pi executable not found")

// LaunchConfig carries everything an AgentLauncher needs to build the pi
// --mode rpc command.
type LaunchConfig struct {
	ExtensionPath  string
	APIURL         string
	APIToken       string
	Dir            string
	SessionDir     string
	ResumeFile     string
	Model          string
	ThinkingLevel  string
	PermissionMode string
	ExtraEnv       []string
}

// AgentLauncher builds the exec.Cmd that starts Pi in RPC mode.
type AgentLauncher interface {
	Command(cfg LaunchConfig) (*exec.Cmd, error)
}

// PiCLI launches the installed `pi` binary in `--mode rpc`.
type PiCLI struct {
	// Path is the pi executable. Empty means "pi" looked up in PATH.
	Path string
}

// Command builds the `pi --mode rpc` command with the embedded Metamong
// extension and loopback API environment variables.
func (p PiCLI) Command(cfg LaunchConfig) (*exec.Cmd, error) {
	name := p.Path
	if name == "" {
		name = "pi"
	}
	bin, err := exec.LookPath(name)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrAgentNotFound, err)
	}

	args := []string{"--mode", "rpc", "-e", cfg.ExtensionPath}
	if cfg.SessionDir != "" {
		args = append(args, "--session-dir", cfg.SessionDir)
	}
	if cfg.ResumeFile != "" {
		args = append(args, "--session", cfg.ResumeFile)
	}
	if cfg.Model != "" {
		args = append(args, "--model", cfg.Model)
	}
	if cfg.ThinkingLevel != "" {
		args = append(args, "--thinking", cfg.ThinkingLevel)
	}

	//nolint:gosec // G204: bin is resolved from PATH for the configured pi executable
	cmd := exec.CommandContext(context.Background(), bin, args...)
	if cfg.Dir != "" {
		cmd.Dir = cfg.Dir
	}
	mode := cfg.PermissionMode
	if mode == "" {
		mode = "auto"
	}
	cmd.Env = append(os.Environ(),
		"METAMONG_API_URL="+cfg.APIURL,
		"METAMONG_API_TOKEN="+cfg.APIToken,
		"METAMONG_PERMISSION_MODE="+mode,
	)
	cmd.Env = append(cmd.Env, cfg.ExtraEnv...)
	return cmd, nil
}
