package desktop_test

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/doodlincorp/metamong/internal/claudetrust"
	"github.com/doodlincorp/metamong/internal/desktop"
	"github.com/doodlincorp/metamong/internal/mcpapproval"
)

// newTrustEnv is newEnv with an approvals store and a Claude config file at
// file, which may not exist yet.
func newTrustEnv(t *testing.T, file string) *env {
	t.Helper()
	e := &env{dir: t.TempDir(), emit: newEmitter(), launcher: &launcher{script: waitScript}}
	e.ctrl = desktop.NewController(desktop.Config{
		Launcher: e.launcher, Emitter: e.emit, Dir: e.dir, ClaudeConfigFile: file,
		MCPApprovals: mcpapproval.Open(filepath.Join(t.TempDir(), "mcp-approvals.json")),
	})
	t.Cleanup(func() {
		if err := e.ctrl.Close(closeCtx(t)); err != nil {
			t.Errorf("Close() error = %v", err)
		}
	})
	return e
}

func TestFolderTrust_NewRefusesAnUntrustedFolder(t *testing.T) {
	e := newTrustEnv(t, filepath.Join(t.TempDir(), ".claude.json"))
	if _, err := e.ctrl.Sessions().New(); !errors.Is(err, desktop.ErrFolderTrustRequired) {
		t.Fatalf("New() error = %v, want ErrFolderTrustRequired", err)
	}
	if n := len(e.launcher.launched()); n != 0 {
		t.Errorf("agent launched %d times, want 0", n)
	}
}

func TestFolderTrust_TrustLetsTheNextStartRun(t *testing.T) {
	file := filepath.Join(t.TempDir(), ".claude.json")
	e := newTrustEnv(t, file)
	if err := e.ctrl.Sessions().TrustWorkFolder(); err != nil {
		t.Fatalf("TrustWorkFolder() error = %v", err)
	}
	ok, err := claudetrust.Trusted(file, e.dir)
	if err != nil || !ok {
		t.Fatalf("Trusted() = %v, %v; want true", ok, err)
	}
	e.newSession(t)
}

func TestFolderTrust_ReopenRefusesAnUntrustedFolder(t *testing.T) {
	file := filepath.Join(t.TempDir(), ".claude.json")
	e := newTrustEnv(t, file)
	s := e.ctrl.Sessions()
	if err := s.TrustWorkFolder(); err != nil {
		t.Fatal(err)
	}
	id := e.newSession(t)
	e.exit(t, id)
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if err := s.Reopen(id); !errors.Is(err, desktop.ErrFolderTrustRequired) {
		t.Fatalf("Reopen() error = %v, want ErrFolderTrustRequired", err)
	}
}

func TestFolderTrust_ComesBeforeMCPApproval(t *testing.T) {
	e := newTrustEnv(t, filepath.Join(t.TempDir(), ".claude.json"))
	if err := os.WriteFile(filepath.Join(e.dir, ".mcp.json"),
		[]byte(`{"mcpServers":{"alpha":{"command":"a"}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := e.ctrl.Sessions().New(); !errors.Is(err, desktop.ErrFolderTrustRequired) {
		t.Fatalf("New() error = %v, want ErrFolderTrustRequired", err)
	}
}

func TestFolderTrust_AnUnreadableConfigLetsClaudeAsk(t *testing.T) {
	file := filepath.Join(t.TempDir(), ".claude.json")
	if err := os.WriteFile(file, []byte(`[]`), 0o600); err != nil {
		t.Fatal(err)
	}
	e := newTrustEnv(t, file)
	e.newSession(t)
	if err := e.ctrl.Sessions().TrustWorkFolder(); !errors.Is(err, claudetrust.ErrInvalidConfig) {
		t.Fatalf("TrustWorkFolder() error = %v, want ErrInvalidConfig", err)
	}
}

func TestFolderTrust_UnavailableWithoutAConfigFile(t *testing.T) {
	e := newEnv(t, waitScript)
	e.newSession(t)
	if err := e.ctrl.Sessions().TrustWorkFolder(); !errors.Is(err, desktop.ErrFolderTrustUnavailable) {
		t.Fatalf("TrustWorkFolder() error = %v, want ErrFolderTrustUnavailable", err)
	}
}
