// Package settings stores user preferences and provider API keys for Metamong.
// Raw API keys are kept only in memory and in a 0600 local file; they are never
// returned to the frontend.
package settings

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// ProviderSpec describes a supported AI provider and its environment variable.
type ProviderSpec struct {
	ID     string
	Name   string
	EnvVar string
}

var supportedProviders = []ProviderSpec{
	{ID: "xai", Name: "xAI (Grok)", EnvVar: "XAI_API_KEY"},
	{ID: "anthropic", Name: "Anthropic (Claude)", EnvVar: "ANTHROPIC_API_KEY"},
	{ID: "openai", Name: "OpenAI", EnvVar: "OPENAI_API_KEY"},
	{ID: "google", Name: "Google (Gemini)", EnvVar: "GEMINI_API_KEY"},
}

// Settings holds user-editable preferences exposed to the frontend.
type Settings struct {
	Locale                string   `json:"locale"`
	WorkDir               string   `json:"work_dir"`
	NotifyFinished        bool     `json:"notify_finished"`
	NotifyWaiting         bool     `json:"notify_waiting"`
	NotifyEnded           bool     `json:"notify_ended"`
	DefaultProvider       string   `json:"default_provider"`
	DefaultModel          string   `json:"default_model"`
	DefaultThinking       string   `json:"default_thinking"`
	DefaultPermissionMode string   `json:"default_permission_mode"`
	EnabledModels         []string `json:"enabled_models"`
}

// PiModelOption represents one model reported by `pi --list-models`.
type PiModelOption struct {
	Provider string `json:"provider"`
	ID       string `json:"id"`
	Context  string `json:"context"`
	MaxOut   string `json:"max_out"`
	Thinking bool   `json:"thinking"`
	Images   bool   `json:"images"`
}

// ProviderStatus reports whether an AI provider has credentials configured,
// without exposing the raw secret.
type ProviderStatus struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	EnvVar     string `json:"env_var"`
	Configured bool   `json:"configured"`
	Source     string `json:"source"` // "saved", "env", or "none"
	MaskedHint string `json:"masked_hint"`
}

// RuntimeInfo reports the detected Pi CLI runtime and active workspace path.
type RuntimeInfo struct {
	PiAvailable bool   `json:"pi_available"`
	PiPath      string `json:"pi_path"`
	PiVersion   string `json:"pi_version"`
	WorkDir     string `json:"work_dir"`
}

// View is the full snapshot returned by SettingsService.
type View struct {
	Settings  Settings         `json:"settings"`
	Providers []ProviderStatus `json:"providers"`
	Runtime   RuntimeInfo      `json:"runtime"`
}

type diskRecord struct {
	Settings Settings          `json:"settings"`
	APIKeys  map[string]string `json:"api_keys,omitempty"`
}

// DefaultSettings returns the baseline preferences before any user edits.
func DefaultSettings() Settings {
	return Settings{
		Locale:                "",
		WorkDir:               "",
		NotifyFinished:        true,
		NotifyWaiting:         true,
		NotifyEnded:           true,
		DefaultProvider:       "",
		DefaultModel:          "",
		DefaultThinking:       "",
		DefaultPermissionMode: "auto",
		EnabledModels:         []string{},
	}
}

// Store manages persisted user settings and provider keys.
type Store struct {
	path           string
	defaultWorkDir string
	getenv         func(string) string
	probe          func(workDir string) RuntimeInfo

	mu       sync.RWMutex
	settings Settings
	apiKeys  map[string]string
}

// Open loads settings from path (if non-empty and present) or initializes defaults.
func Open(path, defaultWorkDir string) (*Store, error) {
	s := &Store{
		path:           path,
		defaultWorkDir: defaultWorkDir,
		getenv:         os.Getenv,
		probe:          probePiRuntime,
		settings:       DefaultSettings(),
		apiKeys:        make(map[string]string),
	}
	if path == "" {
		return s, nil
	}
	data, err := os.ReadFile(filepath.Clean(path)) // #nosec G304 -- path is the user config settings path
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return s, nil
		}
		return nil, fmt.Errorf("read settings: %w", err)
	}
	var rec diskRecord
	if err := json.Unmarshal(data, &rec); err != nil {
		return nil, fmt.Errorf("parse settings: %w", err)
	}
	s.settings = normalizeSettings(rec.Settings)
	for k, v := range rec.APIKeys {
		if isSupportedProvider(k) && strings.TrimSpace(v) != "" {
			s.apiKeys[k] = strings.TrimSpace(v)
		}
	}
	return s, nil
}

// Service returns the Wails-bindable settings service.
func (s *Store) Service() *Service {
	return &Service{store: s}
}

// View returns the current settings, masked provider statuses, and Pi runtime info.
func (s *Store) View() View {
	s.mu.RLock()
	st := s.settings
	providers := make([]ProviderStatus, 0, len(supportedProviders))
	for _, spec := range supportedProviders {
		saved := s.apiKeys[spec.ID]
		envVal := strings.TrimSpace(s.getenv(spec.EnvVar))
		ps := ProviderStatus{
			ID:     spec.ID,
			Name:   spec.Name,
			EnvVar: spec.EnvVar,
			Source: "none",
		}
		switch {
		case saved != "":
			ps.Configured = true
			ps.Source = "saved"
			ps.MaskedHint = maskSecret(saved)
		case envVal != "":
			ps.Configured = true
			ps.Source = "env"
		}
		providers = append(providers, ps)
	}
	workDir := st.WorkDir
	if workDir == "" {
		workDir = s.defaultWorkDir
	}
	probeFn := s.probe
	s.mu.RUnlock()

	return View{
		Settings:  st,
		Providers: providers,
		Runtime:   probeFn(workDir),
	}
}

// Update validates and persists new general/model settings.
func (s *Store) Update(next Settings) (View, error) {
	norm, err := validateSettings(next)
	if err != nil {
		return View{}, err
	}
	s.mu.Lock()
	prev := s.settings
	s.settings = norm
	err = s.saveLocked()
	if err != nil {
		s.settings = prev
	}
	s.mu.Unlock()
	if err != nil {
		return View{}, err
	}
	return s.View(), nil
}

// SetAPIKey saves or removes (when key is empty) a provider API key.
func (s *Store) SetAPIKey(provider, key string) (View, error) {
	provider = strings.TrimSpace(strings.ToLower(provider))
	if !isSupportedProvider(provider) {
		return View{}, fmt.Errorf("unsupported provider: %s", provider)
	}
	trimmed := strings.TrimSpace(key)
	if strings.ContainsAny(trimmed, "\r\n") {
		return View{}, errors.New("API key must not contain newlines")
	}

	s.mu.Lock()
	prev, hadPrev := s.apiKeys[provider]
	if trimmed == "" {
		delete(s.apiKeys, provider)
	} else {
		s.apiKeys[provider] = trimmed
	}
	err := s.saveLocked()
	if err != nil {
		if hadPrev {
			s.apiKeys[provider] = prev
		} else {
			delete(s.apiKeys, provider)
		}
	}
	s.mu.Unlock()
	if err != nil {
		return View{}, err
	}
	return s.View(), nil
}

// Defaults returns the configured defaults for new Pi sessions.
func (s *Store) Defaults() (provider, model, thinking, permMode string) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.settings.DefaultProvider, s.settings.DefaultModel, s.settings.DefaultThinking, s.settings.DefaultPermissionMode
}

// WorkDir returns the configured workspace directory, or empty to use the controller default.
func (s *Store) WorkDir() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.settings.WorkDir
}

// ExtraEnv returns KEY=VALUE entries for all saved provider API keys.
func (s *Store) ExtraEnv() []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var env []string
	for _, spec := range supportedProviders {
		if key := s.apiKeys[spec.ID]; key != "" {
			env = append(env, spec.EnvVar+"="+key)
		}
	}
	return env
}

func (s *Store) saveLocked() error {
	if s.path == "" {
		return nil
	}
	dir := filepath.Dir(s.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create settings dir: %w", err)
	}
	rec := diskRecord{
		Settings: s.settings,
		APIKeys:  s.apiKeys,
	}
	data, err := json.MarshalIndent(rec, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal settings: %w", err)
	}
	tmp, err := os.CreateTemp(dir, "settings-*.tmp")
	if err != nil {
		return fmt.Errorf("create temp settings: %w", err)
	}
	tmpPath := tmp.Name()
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return fmt.Errorf("chmod temp settings: %w", err)
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return fmt.Errorf("write temp settings: %w", err)
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("close temp settings: %w", err)
	}
	if err := os.Rename(tmpPath, s.path); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("replace settings: %w", err)
	}
	return nil
}

// Service exposes settings operations to the Wails frontend.
type Service struct {
	store *Store
}

// Get returns the current settings view.
func (s *Service) Get() View {
	return s.store.View()
}

// Update saves updated general and model preferences.
func (s *Service) Update(next Settings) (View, error) {
	return s.store.Update(next)
}

// SetAPIKey saves a provider API key.
func (s *Service) SetAPIKey(provider, key string) (View, error) {
	return s.store.SetAPIKey(provider, key)
}

// DeleteAPIKey removes a saved provider API key.
func (s *Service) DeleteAPIKey(provider string) (View, error) {
	return s.store.SetAPIKey(provider, "")
}

// ListModels returns models reported by `pi --list-models`.
func (s *Service) ListModels() ([]PiModelOption, error) {
	return s.store.ListPiModels()
}

// ListPiModels runs `pi --list-models` with saved provider keys and parses the output.
func (s *Store) ListPiModels() ([]PiModelOption, error) {
	bin, err := exec.LookPath("pi")
	if err != nil {
		return []PiModelOption{}, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	//nolint:gosec // G204: bin is resolved from PATH for the pi executable
	cmd := exec.CommandContext(ctx, bin, "--list-models")
	cmd.Env = append(os.Environ(), s.ExtraEnv()...)
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("list pi models: %w", err)
	}
	return parsePiListModels(string(out)), nil
}

func parsePiListModels(raw string) []PiModelOption {
	lines := strings.Split(raw, "\n")
	out := make([]PiModelOption, 0, len(lines))
	for _, line := range lines {
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		if strings.EqualFold(fields[0], "provider") && strings.EqualFold(fields[1], "model") {
			continue
		}
		opt := PiModelOption{
			Provider: fields[0],
			ID:       fields[1],
		}
		if len(fields) >= 3 {
			opt.Context = fields[2]
		}
		if len(fields) >= 4 {
			opt.MaxOut = fields[3]
		}
		if len(fields) >= 5 {
			opt.Thinking = strings.EqualFold(fields[4], "yes")
		}
		if len(fields) >= 6 {
			opt.Images = strings.EqualFold(fields[5], "yes")
		}
		out = append(out, opt)
	}
	return out
}

func isSupportedProvider(id string) bool {
	for _, spec := range supportedProviders {
		if spec.ID == id {
			return true
		}
	}
	return false
}

func normalizeSettings(st Settings) Settings {
	st.Locale = strings.TrimSpace(st.Locale)
	st.WorkDir = strings.TrimSpace(st.WorkDir)
	st.DefaultProvider = strings.TrimSpace(st.DefaultProvider)
	st.DefaultModel = strings.TrimSpace(st.DefaultModel)
	st.DefaultThinking = strings.TrimSpace(st.DefaultThinking)
	st.DefaultPermissionMode = strings.TrimSpace(st.DefaultPermissionMode)
	if st.DefaultPermissionMode == "" {
		st.DefaultPermissionMode = "auto"
	}
	seen := make(map[string]bool, len(st.EnabledModels))
	cleaned := make([]string, 0, len(st.EnabledModels))
	for _, item := range st.EnabledModels {
		v := strings.TrimSpace(item)
		if v == "" || seen[v] {
			continue
		}
		seen[v] = true
		cleaned = append(cleaned, v)
	}
	st.EnabledModels = cleaned
	return st
}

func validateSettings(st Settings) (Settings, error) {
	st = normalizeSettings(st)
	switch st.Locale {
	case "", "en", "ko":
	default:
		return Settings{}, fmt.Errorf("unsupported locale: %s", st.Locale)
	}
	switch st.DefaultThinking {
	case "", "off", "minimal", "low", "medium", "high":
	default:
		return Settings{}, fmt.Errorf("unsupported thinking level: %s", st.DefaultThinking)
	}
	switch st.DefaultPermissionMode {
	case "auto", "ask":
	default:
		return Settings{}, fmt.Errorf("unsupported permission mode: %s", st.DefaultPermissionMode)
	}
	if st.WorkDir != "" {
		info, err := os.Stat(st.WorkDir)
		if err != nil || !info.IsDir() {
			return Settings{}, fmt.Errorf("workspace directory does not exist: %s", st.WorkDir)
		}
	}
	return st, nil
}

func maskSecret(s string) string {
	r := []rune(s)
	if len(r) <= 8 {
		return "••••"
	}
	return string(r[:4]) + "••••" + string(r[len(r)-4:])
}

func probePiRuntime(workDir string) RuntimeInfo {
	info := RuntimeInfo{WorkDir: workDir}
	bin, err := exec.LookPath("pi")
	if err != nil {
		return info
	}
	info.PiAvailable = true
	info.PiPath = bin
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	//nolint:gosec // G204: bin is resolved from PATH for the pi executable
	out, err := exec.CommandContext(ctx, bin, "--version").Output()
	if err == nil {
		info.PiVersion = strings.TrimSpace(string(out))
	}
	return info
}
