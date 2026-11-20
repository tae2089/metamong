package session

import (
	"context"
	"os/exec"
	"syscall"
	"time"
)

// claudeSubcommand returns a short-lived "claude <args>" run from dir. It runs
// in its own process group, and cancelling ctx kills the whole group, so
// processes it starts (such as stdio MCP servers it health checks) do not
// outlive it (docs/concurrency.md §5).
func claudeSubcommand(ctx context.Context, path, dir string, args ...string) *exec.Cmd {
	//nolint:gosec // G204: path comes from LookPath; callers pass fixed arguments
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Dir = dir
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
	cmd.WaitDelay = time.Second
	return cmd
}
