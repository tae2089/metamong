package pisession

import (
	"context"
	"crypto/rand"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"sync"
	"time"

	"github.com/tae2089/metamong/internal/pirpc"
	"github.com/tae2089/metamong/internal/toolapi"
)

//go:embed ext/metamong.mjs
var embeddedExtension []byte

// Status is the high-level lifecycle state of a Pi session.
type Status string

// Session lifecycle statuses reported to the UI.
const (
	StatusIdle    Status = "idle"
	StatusWorking Status = "working"
	StatusBlocked Status = "blocked"
	StatusDone    Status = "done"
	StatusExited  Status = "exited"
)

// EventSink receives asynchronous updates from a running Pi session.
type EventSink interface {
	OnStatus(sessionID string, status Status)
	OnEvent(sessionID string, ev pirpc.Event)
	OnExtensionUI(sessionID string, req pirpc.ExtensionUIRequest)
}

// Config configures Start.
type Config struct {
	ID             string
	Dir            string
	SessionDir     string
	ResumeFile     string
	Model          string
	ThinkingLevel  string
	PermissionMode string
	ExtraEnv       []string
	Renderer       toolapi.Renderer
	Inputs         *toolapi.Inputs
	Launcher       AgentLauncher
	Sink           EventSink
}

// Session owns one running Pi RPC subprocess, its loopback tool HTTP server,
// and the temporary embedded extension file.
type Session struct {
	id      string
	rpc     *pirpc.Client
	srv     *http.Server
	inputs  *toolapi.Inputs
	extPath string
	sink    EventSink

	mu          sync.Mutex
	status      Status
	cleanupOnce sync.Once
}

// Start launches a Pi RPC session and returns once its initial get_state
// succeeds.
func Start(ctx context.Context, cfg Config) (*Session, error) {
	if cfg.ID == "" {
		return nil, errors.New("session id is empty")
	}
	if cfg.Renderer == nil {
		return nil, errors.New("renderer is nil")
	}
	if cfg.Inputs == nil {
		return nil, errors.New("inputs is nil")
	}
	launcher := cfg.Launcher
	if launcher == nil {
		launcher = PiCLI{}
	}

	token, err := randomToken()
	if err != nil {
		return nil, fmt.Errorf("generate token: %w", err)
	}
	handler, err := toolapi.NewHandler(token, cfg.Renderer, cfg.Inputs)
	if err != nil {
		return nil, fmt.Errorf("toolapi handler: %w", err)
	}

	ln, err := (&net.ListenConfig{}).Listen(ctx, "tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("listen loopback: %w", err)
	}
	srv := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		_ = srv.Serve(ln)
	}()

	extPath, err := writeTempExtension()
	if err != nil {
		_ = srv.Close()
		return nil, fmt.Errorf("write extension: %w", err)
	}

	apiURL := "http://" + ln.Addr().String()
	cmd, err := launcher.Command(LaunchConfig{
		ExtensionPath:  extPath,
		APIURL:         apiURL,
		APIToken:       token,
		Dir:            cfg.Dir,
		SessionDir:     cfg.SessionDir,
		ResumeFile:     cfg.ResumeFile,
		Model:          cfg.Model,
		ThinkingLevel:  cfg.ThinkingLevel,
		PermissionMode: cfg.PermissionMode,
		ExtraEnv:       cfg.ExtraEnv,
	})
	if err != nil {
		_ = os.Remove(extPath)
		_ = srv.Close()
		return nil, err
	}

	s := &Session{
		id:      cfg.ID,
		srv:     srv,
		inputs:  cfg.Inputs,
		extPath: extPath,
		sink:    cfg.Sink,
		status:  StatusIdle,
	}

	rpcClient, err := pirpc.Start(ctx, cmd, s)
	if err != nil {
		_ = os.Remove(extPath)
		_ = srv.Close()
		return nil, err
	}
	s.rpc = rpcClient

	return s, nil
}

// ID returns the session identifier.
func (s *Session) ID() string {
	return s.id
}

// Status returns the current session status.
func (s *Session) Status() Status {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.status
}

func (s *Session) setStatus(next Status) {
	s.mu.Lock()
	if s.status == StatusExited || s.status == next {
		s.mu.Unlock()
		return
	}
	s.status = next
	s.mu.Unlock()
	if s.sink != nil {
		s.sink.OnStatus(s.id, next)
	}
}

// OnEvent implements pirpc.EventHandler.
func (s *Session) OnEvent(ev pirpc.Event) {
	switch ev.Type {
	case "agent_start":
		s.setStatus(StatusWorking)
	case "tool_execution_start":
		var body struct {
			ToolName string `json:"toolName"`
		}
		if json.Unmarshal(ev.Raw, &body) == nil && body.ToolName == "request_input" {
			s.setStatus(StatusBlocked)
		}
	case "tool_execution_end":
		var body struct {
			ToolName string `json:"toolName"`
		}
		if json.Unmarshal(ev.Raw, &body) == nil && body.ToolName == "request_input" {
			s.setStatus(StatusWorking)
		}
	case "agent_settled":
		s.setStatus(StatusDone)
	}
	if s.sink != nil {
		s.sink.OnEvent(s.id, ev)
	}
}

// OnExtensionUI implements pirpc.EventHandler.
func (s *Session) OnExtensionUI(req pirpc.ExtensionUIRequest) {
	if req.Method == "select" || req.Method == "confirm" || req.Method == "input" || req.Method == "editor" {
		s.setStatus(StatusBlocked)
	}
	if s.sink != nil {
		s.sink.OnExtensionUI(s.id, req)
	}
}

// OnExit implements pirpc.EventHandler.
func (s *Session) OnExit(_ error) {
	s.inputs.CancelAll()
	s.setStatus(StatusExited)
	s.cleanupResources()
}

// Prompt sends a user prompt to Pi.
func (s *Session) Prompt(ctx context.Context, message string, images []pirpc.ImageContent, streamingBehavior string) (string, error) {
	return s.rpc.Prompt(ctx, message, images, streamingBehavior)
}

// Steer sends mid-turn guidance to Pi.
func (s *Session) Steer(ctx context.Context, message string, images []pirpc.ImageContent) error {
	return s.rpc.Steer(ctx, message, images)
}

// FollowUp queues a follow-up message in Pi.
func (s *Session) FollowUp(ctx context.Context, message string, images []pirpc.ImageContent) error {
	return s.rpc.FollowUp(ctx, message, images)
}

// Abort cancels the current generation or tool execution.
func (s *Session) Abort(ctx context.Context) error {
	return s.rpc.Abort(ctx)
}

// Bash runs a shell command directly inside Pi's session environment.
func (s *Session) Bash(ctx context.Context, command string) (pirpc.BashResult, error) {
	return s.rpc.Bash(ctx, command)
}

// AbortBash cancels an active direct bash execution.
func (s *Session) AbortBash(ctx context.Context) error {
	return s.rpc.AbortBash(ctx)
}

// GetState returns Pi's current state.
func (s *Session) GetState(ctx context.Context) (pirpc.State, error) {
	return s.rpc.GetState(ctx)
}

// GetMessages returns Pi's conversation messages.
func (s *Session) GetMessages(ctx context.Context) ([]json.RawMessage, error) {
	return s.rpc.GetMessages(ctx)
}

// GetAvailableModels returns the models available in Pi.
func (s *Session) GetAvailableModels(ctx context.Context) ([]pirpc.ModelInfo, error) {
	return s.rpc.GetAvailableModels(ctx)
}

// SetModel switches the session model.
func (s *Session) SetModel(ctx context.Context, provider, modelID string) (pirpc.ModelInfo, error) {
	return s.rpc.SetModel(ctx, provider, modelID)
}

// SetThinkingLevel updates the session thinking level.
func (s *Session) SetThinkingLevel(ctx context.Context, level string) error {
	return s.rpc.SetThinkingLevel(ctx, level)
}

// Compact compacts the session conversation.
func (s *Session) Compact(ctx context.Context, instructions string) error {
	return s.rpc.Compact(ctx, instructions)
}

// NewSession starts a fresh conversation inside the same Pi process.
func (s *Session) NewSession(ctx context.Context) error {
	return s.rpc.NewSession(ctx)
}

// Fork forks the session at entryID.
func (s *Session) Fork(ctx context.Context, entryID string) (string, error) {
	return s.rpc.Fork(ctx, entryID)
}

// GetForkMessages lists user messages that can be forked.
func (s *Session) GetForkMessages(ctx context.Context) ([]pirpc.ForkMessage, error) {
	return s.rpc.GetForkMessages(ctx)
}

// GetCommands lists slash commands/skills discovered by Pi.
func (s *Session) GetCommands(ctx context.Context) ([]pirpc.SlashCommand, error) {
	return s.rpc.GetCommands(ctx)
}

// GetSessionStats returns token and message stats.
func (s *Session) GetSessionStats(ctx context.Context) (pirpc.SessionStats, error) {
	return s.rpc.GetSessionStats(ctx)
}

// RespondUI sends an extension_ui_response back to Pi and restores working status.
func (s *Session) RespondUI(resp pirpc.ExtensionUIResponse) error {
	err := s.rpc.SendExtensionUIResponse(resp)
	if err == nil {
		s.setStatus(StatusWorking)
	}
	return err
}

// Close shuts down the Pi subprocess, cancels pending form inputs, stops the
// loopback HTTP server, and removes the temporary extension file.
func (s *Session) Close() error {
	s.inputs.CancelAll()
	err := s.rpc.Close()
	s.cleanupResources()
	return err
}

func (s *Session) cleanupResources() {
	s.cleanupOnce.Do(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = s.srv.Shutdown(ctx)
		_ = os.Remove(s.extPath)
	})
}

func randomToken() (string, error) {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(b[:]), nil
}

func writeTempExtension() (string, error) {
	f, err := os.CreateTemp("", "metamong-pi-ext-*.mjs")
	if err != nil {
		return "", err
	}
	path := f.Name()
	if err := f.Chmod(0o600); err != nil {
		_ = f.Close()
		_ = os.Remove(path)
		return "", err
	}
	if _, err := f.Write(embeddedExtension); err != nil {
		_ = f.Close()
		_ = os.Remove(path)
		return "", err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(path)
		return "", err
	}
	return path, nil
}
