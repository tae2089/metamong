package session_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/doodlincorp/metamong/internal/session"
)

// A timed-out "claude mcp list" must not leave the processes it started, such
// as stdio MCP servers it health checks, running after the call returns.
func TestClaudeCode_MCPInventory_TimeoutKillsChildProcesses(t *testing.T) {
	dir := t.TempDir()
	pidFile := filepath.Join(dir, "child.pid")
	claude := filepath.Join(dir, "claude")
	script := "#!/bin/sh\nsleep 300 &\necho $! > '" + pidFile + "'\nwait\n"
	if err := os.WriteFile(claude, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	if _, err := (session.ClaudeCode{Path: claude}).MCPInventory(ctx, dir); err == nil {
		t.Fatal("MCPInventory() error = nil, want the timeout")
	}

	raw, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatalf("fake claude did not start its child: %v", err)
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		err := syscall.Kill(pid, 0)
		if errors.Is(err, syscall.ESRCH) {
			return
		}
		if time.Now().After(deadline) {
			_ = syscall.Kill(pid, syscall.SIGKILL)
			t.Fatalf("child process %d still runs after MCPInventory returned", pid)
		}
		time.Sleep(20 * time.Millisecond)
	}
}
