package desktop_test

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/doodlincorp/metamong/internal/desktop"
	"github.com/doodlincorp/metamong/internal/mcpapproval"
	"github.com/doodlincorp/metamong/internal/session"
)

// newApprovalEnv is newEnv with an approvals store and a .mcp.json that has
// the servers alpha and beta.
func newApprovalEnv(t *testing.T) *env {
	t.Helper()
	e := &env{dir: t.TempDir(), emit: newEmitter(), launcher: &launcher{script: waitScript}}
	if err := os.WriteFile(filepath.Join(e.dir, ".mcp.json"),
		[]byte(`{"mcpServers":{"beta":{"command":"b"},"alpha":{"command":"a"}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	store := mcpapproval.Open(filepath.Join(t.TempDir(), "mcp-approvals.json"))
	e.ctrl = desktop.NewController(desktop.Config{
		Launcher: e.launcher, Emitter: e.emit, Dir: e.dir, MCPApprovals: store,
	})
	t.Cleanup(func() {
		if err := e.ctrl.Close(closeCtx(t)); err != nil {
			t.Errorf("Close() error = %v", err)
		}
	})
	return e
}

func TestMCPApproval_NewRefusesWhileAServerIsUndecided(t *testing.T) {
	e := newApprovalEnv(t)
	s := e.ctrl.Sessions()
	if err := s.DecideMCPServer("alpha", true); err != nil {
		t.Fatal(err)
	}
	if _, err := s.New(); !errors.Is(err, desktop.ErrMCPApprovalRequired) {
		t.Fatalf("New() error = %v, want ErrMCPApprovalRequired", err)
	}
	if n := len(e.launcher.launched()); n != 0 {
		t.Errorf("agent launched %d times, want 0", n)
	}
	pending, err := s.PendingMCPServers()
	if err != nil || !slices.Equal(pending, []string{"beta"}) {
		t.Fatalf("PendingMCPServers() = %v, %v; want [beta]", pending, err)
	}
}

func TestMCPApproval_DecisionsReachClaudeSettings(t *testing.T) {
	e := newApprovalEnv(t)
	s := e.ctrl.Sessions()
	if err := s.DecideMCPServer("alpha", true); err != nil {
		t.Fatal(err)
	}
	if err := s.DecideMCPServer("beta", false); err != nil {
		t.Fatal(err)
	}
	e.newSession(t)
	raw, err := os.ReadFile(e.launcher.last(t).SettingsPath)
	if err != nil {
		t.Fatal(err)
	}
	var settings struct {
		Enabled  []string `json:"enabledMcpjsonServers"`  //nolint:tagliatelle // Claude Code key
		Disabled []string `json:"disabledMcpjsonServers"` //nolint:tagliatelle // Claude Code key
	}
	if err := json.Unmarshal(raw, &settings); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(settings.Enabled, []string{"alpha"}) || !slices.Equal(settings.Disabled, []string{"beta"}) {
		t.Fatalf("settings decisions = %+v, want alpha enabled and beta disabled", settings)
	}
}

func TestMCPApproval_ReopenRefusesWhileAServerIsUndecided(t *testing.T) {
	e := newApprovalEnv(t)
	s := e.ctrl.Sessions()
	for _, name := range []string{"alpha", "beta"} {
		if err := s.DecideMCPServer(name, true); err != nil {
			t.Fatal(err)
		}
	}
	id := e.newSession(t)
	e.exit(t, id)
	if err := os.WriteFile(filepath.Join(e.dir, ".mcp.json"),
		[]byte(`{"mcpServers":{"alpha":{},"beta":{},"gamma":{}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := s.Reopen(id); !errors.Is(err, desktop.ErrMCPApprovalRequired) {
		t.Fatalf("Reopen() error = %v, want ErrMCPApprovalRequired", err)
	}
}

func TestMCPApproval_DecideRefusesNamesNotInTheConfig(t *testing.T) {
	e := newApprovalEnv(t)
	s := e.ctrl.Sessions()
	if err := s.DecideMCPServer("other", true); !errors.Is(err, desktop.ErrUnknownMCPServer) {
		t.Fatalf("DecideMCPServer(other) = %v, want ErrUnknownMCPServer", err)
	}
	pending, err := s.PendingMCPServers()
	if err != nil || !slices.Equal(pending, []string{"alpha", "beta"}) {
		t.Fatalf("PendingMCPServers() = %v, %v; want [alpha beta]", pending, err)
	}
}

func TestMCPApproval_NewRefusesAnInvalidConfig(t *testing.T) {
	e := newApprovalEnv(t)
	if err := os.WriteFile(filepath.Join(e.dir, ".mcp.json"), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := e.ctrl.Sessions().New(); !errors.Is(err, mcpapproval.ErrInvalidConfig) {
		t.Fatalf("New() error = %v, want ErrInvalidConfig", err)
	}
}

func decideAll(t *testing.T, s *desktop.SessionService) {
	t.Helper()
	for _, name := range []string{"alpha", "beta"} {
		if err := s.DecideMCPServer(name, true); err != nil {
			t.Fatal(err)
		}
	}
}

func TestMCPApproval_ChangedServerConfigIsAskedAgain(t *testing.T) {
	e := newApprovalEnv(t)
	s := e.ctrl.Sessions()
	decideAll(t, s)
	if err := os.WriteFile(filepath.Join(e.dir, ".mcp.json"),
		[]byte(`{"mcpServers":{"beta":{"command":"b"},"alpha":{"command":"other"}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.New(); !errors.Is(err, desktop.ErrMCPApprovalRequired) {
		t.Fatalf("New() error = %v, want ErrMCPApprovalRequired", err)
	}
	pending, err := s.PendingMCPServers()
	if err != nil || !slices.Equal(pending, []string{"alpha"}) {
		t.Fatalf("PendingMCPServers() = %v, %v; want [alpha]", pending, err)
	}
}

func TestMCPApproval_RestartRefusesAndKeepsTheSession(t *testing.T) {
	projects := claudeConfigDir(t)
	e := newApprovalEnv(t)
	s := e.ctrl.Sessions()
	decideAll(t, s)
	id := e.newSession(t)
	path := filepath.Join(projects, "c0ffee00-0000-4000-8000-000000000041.jsonl")
	writeTranscript(t, path, userLine("u1", "hello"))
	e.postPromptHook(t, path)
	e.postStatusHook(t, "Stop", path)
	if err := os.WriteFile(filepath.Join(e.dir, ".mcp.json"),
		[]byte(`{"mcpServers":{"alpha":{"command":"a"},"beta":{"command":"b"},"gamma":{}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := s.ChangePermissionMode(id, "plan"); !errors.Is(err, desktop.ErrMCPApprovalRequired) {
		t.Fatalf("ChangePermissionMode() error = %v, want ErrMCPApprovalRequired", err)
	}
	if n := len(e.launcher.launched()); n != 1 {
		t.Errorf("agent launched %d times, want 1", n)
	}
	if list := s.List(); len(list) != 1 || list[0].Status == session.StatusExited {
		t.Errorf("List() = %+v, want the session still running", list)
	}
}

func TestMCPApproval_BrokenApprovalsFileRefusesNew(t *testing.T) {
	e := &env{dir: t.TempDir(), emit: newEmitter(), launcher: &launcher{script: waitScript}}
	if err := os.WriteFile(filepath.Join(e.dir, ".mcp.json"), []byte(`{"mcpServers":{"alpha":{}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	approvals := filepath.Join(t.TempDir(), "mcp-approvals.json")
	if err := os.WriteFile(approvals, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	e.ctrl = desktop.NewController(desktop.Config{
		Launcher: e.launcher, Emitter: e.emit, Dir: e.dir, MCPApprovals: mcpapproval.Open(approvals),
	})
	t.Cleanup(func() {
		if err := e.ctrl.Close(closeCtx(t)); err != nil {
			t.Errorf("Close() error = %v", err)
		}
	})
	if _, err := e.ctrl.Sessions().New(); !errors.Is(err, mcpapproval.ErrInvalidApprovals) {
		t.Fatalf("New() error = %v, want ErrInvalidApprovals", err)
	}
}

func TestMCPApproval_PendingIsAnEmptyListWhenNothingIsAsked(t *testing.T) {
	t.Run("no store", func(t *testing.T) {
		e := newEnv(t, waitScript)
		if err := os.WriteFile(filepath.Join(e.dir, ".mcp.json"), []byte(`{"mcpServers":{"alpha":{}}}`), 0o600); err != nil {
			t.Fatal(err)
		}
		got, err := e.ctrl.Sessions().PendingMCPServers()
		if err != nil || got == nil || len(got) != 0 {
			t.Fatalf("PendingMCPServers() = %#v, %v; want [], nil", got, err)
		}
		e.newSession(t)
	})
	t.Run("no servers", func(t *testing.T) {
		e := newApprovalEnv(t)
		if err := os.Remove(filepath.Join(e.dir, ".mcp.json")); err != nil {
			t.Fatal(err)
		}
		got, err := e.ctrl.Sessions().PendingMCPServers()
		if err != nil || got == nil || len(got) != 0 {
			t.Fatalf("PendingMCPServers() = %#v, %v; want [], nil", got, err)
		}
	})
}
