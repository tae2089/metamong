package settings

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestStore_UpdateAndPersist(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "settings.json")
	workDir := t.TempDir()

	st, err := Open(path, workDir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	st.probe = func(wd string) RuntimeInfo {
		return RuntimeInfo{PiAvailable: true, PiPath: "/usr/local/bin/pi", PiVersion: "1.7.0", WorkDir: wd}
	}

	next := DefaultSettings()
	next.Locale = "ko"
	next.DefaultProvider = "xai"
	next.DefaultModel = "grok-4"
	next.DefaultThinking = "high"
	next.DefaultPermissionMode = "ask"
	next.NotifyEnded = false
	next.EnabledModels = []string{"xai/grok-4", "anthropic/claude-sonnet-4", "xai/grok-4"}

	view, err := st.Update(next)
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if view.Settings.Locale != "ko" || view.Settings.DefaultModel != "grok-4" || view.Settings.NotifyEnded {
		t.Fatalf("unexpected settings view: %+v", view.Settings)
	}
	if len(view.Settings.EnabledModels) != 2 || view.Settings.EnabledModels[0] != "xai/grok-4" {
		t.Fatalf("enabled_models = %v, want 2 deduplicated entries", view.Settings.EnabledModels)
	}

	// Reload from disk and confirm permissions & values.
	fi, err := os.Stat(path)
	if err != nil {
		t.Fatalf("Stat: %v", err)
	}
	if fi.Mode().Perm() != 0o600 {
		t.Fatalf("settings file mode = %o, want 0600", fi.Mode().Perm())
	}

	reloaded, err := Open(path, workDir)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	prov, model, thinking, perm := reloaded.Defaults()
	if prov != "xai" || model != "grok-4" || thinking != "high" || perm != "ask" {
		t.Fatalf("reloaded defaults = (%q, %q, %q, %q)", prov, model, thinking, perm)
	}
}

func TestStore_APIKeysMaskedAndInjected(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "settings.json")

	st, err := Open(path, dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	st.getenv = func(k string) string {
		if k == "ANTHROPIC_API_KEY" {
			return "sk-ant-env-secret-1234"
		}
		return ""
	}
	st.probe = func(wd string) RuntimeInfo { return RuntimeInfo{WorkDir: wd} }

	secret := "xai-super-secret-token-9876"
	view, err := st.SetAPIKey("xai", secret)
	if err != nil {
		t.Fatalf("SetAPIKey: %v", err)
	}

	xai := findProvider(t, view, "xai")
	anthropic := findProvider(t, view, "anthropic")
	if !xai.Configured || xai.Source != "saved" {
		t.Fatalf("xai status = %+v", xai)
	}
	if strings.Contains(xai.MaskedHint, "super-secret") || xai.MaskedHint != "xai-••••9876" {
		t.Fatalf("xai masked hint = %q, want xai-••••9876", xai.MaskedHint)
	}
	if !anthropic.Configured || anthropic.Source != "env" || anthropic.MaskedHint != "" {
		t.Fatalf("anthropic status = %+v", anthropic)
	}

	env := st.ExtraEnv()
	if !slices.Contains(env, "XAI_API_KEY="+secret) {
		t.Fatalf("ExtraEnv = %v, want XAI_API_KEY", env)
	}

	// Delete key
	view, err = st.Service().DeleteAPIKey("xai")
	if err != nil {
		t.Fatalf("DeleteAPIKey: %v", err)
	}
	if got := findProvider(t, view, "xai"); got.Configured {
		t.Fatalf("expected xai unconfigured after delete: %+v", got)
	}
}

func findProvider(t *testing.T, view View, id string) ProviderStatus {
	t.Helper()
	for _, p := range view.Providers {
		if p.ID == id {
			return p
		}
	}
	t.Fatalf("provider %q not found in %+v", id, view.Providers)
	return ProviderStatus{}
}

func TestParsePiListModels(t *testing.T) {
	raw := `provider     model                 context  max-out  thinking  images
xai          grok-4                256K     64K      yes       yes
anthropic    claude-sonnet-4-5     200K     64K      yes       no
`
	got := parsePiListModels(raw)
	if len(got) != 2 {
		t.Fatalf("len(got) = %d, want 2", len(got))
	}
	if got[0].Provider != "xai" || got[0].ID != "grok-4" || !got[0].Thinking || !got[0].Images {
		t.Fatalf("got[0] = %+v", got[0])
	}
	if got[1].Provider != "anthropic" || got[1].ID != "claude-sonnet-4-5" || got[1].Images {
		t.Fatalf("got[1] = %+v", got[1])
	}
}
