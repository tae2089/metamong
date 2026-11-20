package mcpapproval_test

import (
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/doodlincorp/metamong/internal/mcpapproval"
)

func writeMCPConfig(t *testing.T, dir, body string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, ".mcp.json"), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func projectServers(t *testing.T, body string) map[string]string {
	t.Helper()
	dir := t.TempDir()
	writeMCPConfig(t, dir, body)
	got, err := mcpapproval.ProjectServers(dir)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func sameSplit(a, b mcpapproval.Split) bool {
	return slices.Equal(a.Enabled, b.Enabled) && slices.Equal(a.Disabled, b.Disabled) &&
		slices.Equal(a.Pending, b.Pending)
}

func TestProjectServers_NoFileMeansNoServers(t *testing.T) {
	got, err := mcpapproval.ProjectServers(t.TempDir())
	if err != nil || len(got) != 0 {
		t.Fatalf("ProjectServers() = %v, %v; want none, nil", got, err)
	}
}

func TestProjectServers_NoServerKeyMeansNoServers(t *testing.T) {
	for _, body := range []string{`{}`, `{"mcpServers":null}`} {
		if got := projectServers(t, body); len(got) != 0 {
			t.Errorf("ProjectServers(%s) = %v, want none", body, got)
		}
	}
}

func TestProjectServers_ReturnsEachServer(t *testing.T) {
	got := projectServers(t, `{"mcpServers":{"zeta":{"command":"z"},"alpha":{"url":"https://example.invalid"}}}`)
	names := slices.Sorted(maps.Keys(got))
	if want := []string{"alpha", "zeta"}; !slices.Equal(names, want) {
		t.Fatalf("ProjectServers() names = %v, want %v", names, want)
	}
	if got["alpha"] == "" || got["alpha"] == got["zeta"] {
		t.Fatalf("ProjectServers() fingerprints = %v, want distinct and set", got)
	}
}

func TestProjectServers_FingerprintFollowsTheConfigNotTheSpacing(t *testing.T) {
	a := projectServers(t, `{"mcpServers":{"s":{"command":"a"}}}`)["s"]
	spaced := projectServers(t, "{ \"mcpServers\": { \"s\": { \"command\" : \"a\" } } }")["s"]
	changed := projectServers(t, `{"mcpServers":{"s":{"command":"b"}}}`)["s"]
	if a != spaced {
		t.Errorf("fingerprint changed with spacing: %q vs %q", a, spaced)
	}
	if a == changed {
		t.Errorf("fingerprint did not change with the command: %q", a)
	}
}

func TestProjectServers_RejectsInvalidFiles(t *testing.T) {
	for name, body := range map[string]string{
		"not json":       "{",
		"not an object":  `[]`,
		"null":           `null`,
		"servers list":   `{"mcpServers":[]}`,
		"servers string": `{"mcpServers":"x"}`,
		"over the limit": `{"mcpServers":{},"pad":"` + strings.Repeat("a", 1<<20) + `"}`,
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			writeMCPConfig(t, dir, body)
			if _, err := mcpapproval.ProjectServers(dir); !errors.Is(err, mcpapproval.ErrInvalidConfig) {
				t.Fatalf("ProjectServers() error = %v, want ErrInvalidConfig", err)
			}
		})
	}
}

func TestStore_KeepsDecisionsAcrossOpens(t *testing.T) {
	path := filepath.Join(t.TempDir(), "metamong", "mcp-approvals.json")
	s := mcpapproval.Open(path)
	if err := s.Decide("alpha", "fa", true); err != nil {
		t.Fatal(err)
	}
	if err := s.Decide("beta", "fb", false); err != nil {
		t.Fatal(err)
	}
	if err := s.Decide("alpha", "fa", false); err != nil {
		t.Fatal(err)
	}
	got, err := mcpapproval.Open(path).Split(map[string]string{"alpha": "fa", "beta": "fb", "gamma": "fg"})
	if err != nil {
		t.Fatal(err)
	}
	want := mcpapproval.Split{Disabled: []string{"alpha", "beta"}, Pending: []string{"gamma"}}
	if !sameSplit(got, want) {
		t.Fatalf("Split() = %+v, want %+v", got, want)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Errorf("approvals file mode = %o, want 600", perm)
	}
}

func TestStore_ChangedConfigIsAskedAgain(t *testing.T) {
	s := mcpapproval.Open(filepath.Join(t.TempDir(), "a.json"))
	if err := s.Decide("alpha", "old", true); err != nil {
		t.Fatal(err)
	}
	got, err := s.Split(map[string]string{"alpha": "new"})
	if err != nil {
		t.Fatal(err)
	}
	if want := (mcpapproval.Split{Pending: []string{"alpha"}}); !sameSplit(got, want) {
		t.Fatalf("Split() = %+v, want %+v", got, want)
	}
}

func TestStore_SplitLeavesOutNamesNotAsked(t *testing.T) {
	s := mcpapproval.Open(filepath.Join(t.TempDir(), "a.json"))
	if err := s.Decide("gone", "f", true); err != nil {
		t.Fatal(err)
	}
	if err := s.Decide("kept", "f", true); err != nil {
		t.Fatal(err)
	}
	got, err := s.Split(map[string]string{"kept": "f"})
	if err != nil {
		t.Fatal(err)
	}
	if want := (mcpapproval.Split{Enabled: []string{"kept"}}); !sameSplit(got, want) {
		t.Fatalf("Split() = %+v, want only kept enabled", got)
	}
}

func TestStore_MissingFileMeansNoDecisions(t *testing.T) {
	got, err := mcpapproval.Open(filepath.Join(t.TempDir(), "none.json")).Split(map[string]string{"a": "f"})
	if err != nil || !slices.Equal(got.Pending, []string{"a"}) {
		t.Fatalf("Split() = %+v, %v; want a pending", got, err)
	}
}

func TestStore_BrokenFileIsInvalid(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.json")
	if err := os.WriteFile(path, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	s := mcpapproval.Open(path)
	if _, err := s.Split(map[string]string{"a": "f"}); !errors.Is(err, mcpapproval.ErrInvalidApprovals) {
		t.Errorf("Split() on a broken file = %v, want ErrInvalidApprovals", err)
	}
	if err := s.Decide("a", "f", true); !errors.Is(err, mcpapproval.ErrInvalidApprovals) {
		t.Errorf("Decide() on a broken file = %v, want ErrInvalidApprovals", err)
	}
}

func TestStore_ConcurrentDecisionsAreAllKept(t *testing.T) {
	s := mcpapproval.Open(filepath.Join(t.TempDir(), "a.json"))
	names := []string{"a", "b", "c", "d", "e", "f", "g", "h"}
	servers := map[string]string{}
	var wg sync.WaitGroup
	for _, name := range names {
		servers[name] = "f"
		wg.Go(func() {
			if err := s.Decide(name, "f", true); err != nil {
				t.Error(err)
			}
			if _, err := s.Split(map[string]string{name: "f"}); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	got, err := s.Split(servers)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(got.Enabled, names) {
		t.Fatalf("Split().Enabled = %v, want %v", got.Enabled, names)
	}
}
