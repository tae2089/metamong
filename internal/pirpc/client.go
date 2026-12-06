package pirpc

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"os/exec"
	"strconv"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

const (
	gracefulShutdownTimeout = 3 * time.Second
	sigtermTimeout          = 1 * time.Second
	readerBufferSize        = 64 * 1024
)

type rpcResponse struct {
	ID      string          `json:"id,omitempty"`
	Type    string          `json:"type"`
	Command string          `json:"command"`
	Success bool            `json:"success"`
	Data    json.RawMessage `json:"data,omitempty"`
	Error   string          `json:"error,omitempty"`
}

type pendingCall struct {
	ch chan rpcResponse
}

// Client manages one `pi --mode rpc` child process.
type Client struct {
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	handler EventHandler

	writeMu sync.Mutex

	mu      sync.Mutex
	pending map[string]*pendingCall
	closed  bool

	nextID atomic.Uint64
	done   chan struct{}
	exitMu sync.Mutex
	exit   error
}

// Start launches cmd as a `pi --mode rpc` subprocess and starts reading its
// stdout/stderr streams. Call Close to stop the process and release resources.
func Start(_ context.Context, cmd *exec.Cmd, handler EventHandler) (*Client, error) {
	if cmd == nil {
		return nil, errors.New("pi rpc command is nil")
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, fmt.Errorf("stdin pipe: %w", err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return nil, fmt.Errorf("stdout pipe: %w", err)
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		_ = stdin.Close()
		return nil, fmt.Errorf("stderr pipe: %w", err)
	}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start pi rpc: %w", err)
	}

	c := &Client{
		cmd:     cmd,
		stdin:   stdin,
		handler: handler,
		pending: make(map[string]*pendingCall),
		done:    make(chan struct{}),
	}

	var ioWG sync.WaitGroup
	ioWG.Add(2)
	go func() {
		defer ioWG.Done()
		c.readStdout(stdout)
	}()
	go func() {
		defer ioWG.Done()
		c.drainStderr(stderr)
	}()
	go func() {
		ioWG.Wait()
		waitErr := cmd.Wait()
		c.exitMu.Lock()
		c.exit = waitErr
		c.exitMu.Unlock()
		c.failAllPending()
		close(c.done)
		if c.handler != nil {
			c.handler.OnExit(waitErr)
		}
	}()

	return c, nil
}

func (c *Client) readStdout(r io.Reader) {
	br := bufio.NewReaderSize(r, readerBufferSize)
	for {
		line, err := br.ReadBytes('\n')
		if len(line) > 0 {
			trimmed := bytes.TrimRight(line, "\r\n")
			if len(trimmed) > 0 {
				c.dispatchLine(trimmed)
			}
		}
		if err != nil {
			if !errors.Is(err, io.EOF) {
				slog.Debug("pi rpc stdout read ended", "err", err)
			}
			return
		}
	}
}

func (c *Client) drainStderr(r io.Reader) {
	br := bufio.NewReaderSize(r, 8*1024)
	for {
		line, err := br.ReadBytes('\n')
		if len(line) > 0 {
			trimmed := bytes.TrimSpace(line)
			if len(trimmed) > 0 {
				slog.Debug("pi stderr", "line", string(trimmed))
			}
		}
		if err != nil {
			return
		}
	}
}

func (c *Client) dispatchLine(line []byte) {
	var header struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(line, &header); err != nil {
		slog.Warn("ignore malformed pi rpc line", "err", err)
		return
	}

	switch header.Type {
	case "response":
		var resp rpcResponse
		if err := json.Unmarshal(line, &resp); err != nil {
			slog.Warn("decode pi rpc response", "err", err)
			return
		}
		if resp.ID == "" {
			slog.Warn("pi rpc response without id", "command", resp.Command, "error", resp.Error)
			return
		}
		c.mu.Lock()
		p, ok := c.pending[resp.ID]
		if ok {
			delete(c.pending, resp.ID)
		}
		c.mu.Unlock()
		if ok {
			p.ch <- resp
		}
	case "extension_ui_request":
		if c.handler == nil {
			return
		}
		var req ExtensionUIRequest
		if err := json.Unmarshal(line, &req); err != nil {
			slog.Warn("decode pi extension_ui_request", "err", err)
			return
		}
		c.handler.OnExtensionUI(req)
	default:
		if c.handler == nil {
			return
		}
		rawCopy := make(json.RawMessage, len(line))
		copy(rawCopy, line)
		c.handler.OnEvent(Event{
			Type: header.Type,
			Raw:  rawCopy,
		})
	}
}

func (c *Client) failAllPending() {
	c.mu.Lock()
	c.closed = true
	pending := c.pending
	c.pending = make(map[string]*pendingCall)
	c.mu.Unlock()

	for _, p := range pending {
		close(p.ch)
	}
}

func (c *Client) writeJSON(v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return fmt.Errorf("encode pi rpc message: %w", err)
	}
	b = append(b, '\n')

	c.writeMu.Lock()
	defer c.writeMu.Unlock()

	c.mu.Lock()
	closed := c.closed
	c.mu.Unlock()
	if closed {
		return ErrClosed
	}
	if _, err := c.stdin.Write(b); err != nil {
		return fmt.Errorf("write pi rpc stdin: %w", err)
	}
	return nil
}

// Call sends a JSON command with an auto-generated id and waits for its matching
// response. It returns the raw `data` field on success.
func (c *Client) Call(ctx context.Context, cmd map[string]any) (json.RawMessage, error) {
	id := "req-" + strconv.FormatUint(c.nextID.Add(1), 10)
	payload := make(map[string]any, len(cmd)+1)
	maps.Copy(payload, cmd)
	payload["id"] = id

	p := &pendingCall{ch: make(chan rpcResponse, 1)}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil, ErrClosed
	}
	c.pending[id] = p
	c.mu.Unlock()

	if err := c.writeJSON(payload); err != nil {
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
		return nil, err
	}

	select {
	case resp, ok := <-p.ch:
		if !ok {
			return nil, ErrClosed
		}
		if !resp.Success {
			if resp.Error == "" {
				return nil, fmt.Errorf("pi rpc %s failed", resp.Command)
			}
			return nil, fmt.Errorf("pi rpc %s: %s", resp.Command, resp.Error)
		}
		return resp.Data, nil
	case <-ctx.Done():
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
		return nil, ctx.Err()
	}
}

// SendExtensionUIResponse writes an extension_ui_response record to Pi's stdin.
func (c *Client) SendExtensionUIResponse(resp ExtensionUIResponse) error {
	payload := map[string]any{
		"type": "extension_ui_response",
		"id":   resp.ID,
	}
	switch {
	case resp.Cancelled:
		payload["cancelled"] = true
	case resp.Confirmed != nil:
		payload["confirmed"] = *resp.Confirmed
	default:
		payload["value"] = resp.Value
	}
	return c.writeJSON(payload)
}

// Prompt sends a user message to Pi and returns the disposition ("started",
// "queued", "handled", etc.).
func (c *Client) Prompt(ctx context.Context, message string, images []ImageContent, streamingBehavior string) (string, error) {
	cmd := map[string]any{
		"type":    "prompt",
		"message": message,
	}
	if len(images) > 0 {
		cmd["images"] = images
	}
	if streamingBehavior != "" {
		cmd["streamingBehavior"] = streamingBehavior
	}
	data, err := c.Call(ctx, cmd)
	if err != nil {
		return "", err
	}
	var out struct {
		Disposition string `json:"disposition"`
	}
	if len(data) > 0 {
		if err := json.Unmarshal(data, &out); err != nil {
			return "", fmt.Errorf("decode prompt response: %w", err)
		}
	}
	return out.Disposition, nil
}

// Steer injects mid-turn guidance while Pi is streaming.
func (c *Client) Steer(ctx context.Context, message string, images []ImageContent) error {
	cmd := map[string]any{
		"type":    "steer",
		"message": message,
	}
	if len(images) > 0 {
		cmd["images"] = images
	}
	_, err := c.Call(ctx, cmd)
	return err
}

// FollowUp queues a message to run after the current turn settles.
func (c *Client) FollowUp(ctx context.Context, message string, images []ImageContent) error {
	cmd := map[string]any{
		"type":    "follow_up",
		"message": message,
	}
	if len(images) > 0 {
		cmd["images"] = images
	}
	_, err := c.Call(ctx, cmd)
	return err
}

// BashResult holds the result of a direct Pi RPC `bash` command.
type BashResult struct {
	Output    string `json:"output"`
	ExitCode  int    `json:"exitCode"`
	Cancelled bool   `json:"cancelled"`
	Truncated bool   `json:"truncated"`
}

// Bash executes a shell command directly via Pi's RPC `bash` command.
func (c *Client) Bash(ctx context.Context, command string) (BashResult, error) {
	data, err := c.Call(ctx, map[string]any{
		"type":    "bash",
		"command": command,
	})
	if err != nil {
		return BashResult{}, err
	}
	var res BashResult
	if err := json.Unmarshal(data, &res); err != nil {
		return BashResult{}, fmt.Errorf("decode bash: %w", err)
	}
	return res, nil
}

// AbortBash cancels an in-flight RPC `bash` execution.
func (c *Client) AbortBash(ctx context.Context) error {
	_, err := c.Call(ctx, map[string]any{"type": "abort_bash"})
	return err
}

// Abort cancels the active generation or tool execution.
func (c *Client) Abort(ctx context.Context) error {
	_, err := c.Call(ctx, map[string]any{"type": "abort"})
	return err
}

// GetState returns Pi's current session state.
func (c *Client) GetState(ctx context.Context) (State, error) {
	data, err := c.Call(ctx, map[string]any{"type": "get_state"})
	if err != nil {
		return State{}, err
	}
	var st State
	if err := json.Unmarshal(data, &st); err != nil {
		return State{}, fmt.Errorf("decode get_state: %w", err)
	}
	return st, nil
}

// GetMessages returns the current conversation messages as raw JSON objects.
func (c *Client) GetMessages(ctx context.Context) ([]json.RawMessage, error) {
	data, err := c.Call(ctx, map[string]any{"type": "get_messages"})
	if err != nil {
		return nil, err
	}
	var out struct {
		Messages []json.RawMessage `json:"messages"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, fmt.Errorf("decode get_messages: %w", err)
	}
	return out.Messages, nil
}

// GetAvailableModels lists models available in the active Pi environment.
func (c *Client) GetAvailableModels(ctx context.Context) ([]ModelInfo, error) {
	data, err := c.Call(ctx, map[string]any{"type": "get_available_models"})
	if err != nil {
		return nil, err
	}
	var out struct {
		Models []ModelInfo `json:"models"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, fmt.Errorf("decode get_available_models: %w", err)
	}
	return out.Models, nil
}

// SetModel switches the active model for the session.
func (c *Client) SetModel(ctx context.Context, provider, modelID string) (ModelInfo, error) {
	data, err := c.Call(ctx, map[string]any{
		"type":     "set_model",
		"provider": provider,
		"modelId":  modelID,
	})
	if err != nil {
		return ModelInfo{}, err
	}
	var m ModelInfo
	if err := json.Unmarshal(data, &m); err != nil {
		return ModelInfo{}, fmt.Errorf("decode set_model: %w", err)
	}
	return m, nil
}

// SetThinkingLevel updates the session's thinking level.
func (c *Client) SetThinkingLevel(ctx context.Context, level string) error {
	_, err := c.Call(ctx, map[string]any{
		"type":  "set_thinking_level",
		"level": level,
	})
	return err
}

// Compact compacts the session conversation history.
func (c *Client) Compact(ctx context.Context, customInstructions string) error {
	cmd := map[string]any{"type": "compact"}
	if customInstructions != "" {
		cmd["customInstructions"] = customInstructions
	}
	_, err := c.Call(ctx, cmd)
	return err
}

// NewSession resets the Pi process to a fresh session.
func (c *Client) NewSession(ctx context.Context) error {
	_, err := c.Call(ctx, map[string]any{"type": "new_session"})
	return err
}

// Fork forks the session at entryID.
func (c *Client) Fork(ctx context.Context, entryID string) (string, error) {
	data, err := c.Call(ctx, map[string]any{
		"type":    "fork",
		"entryId": entryID,
	})
	if err != nil {
		return "", err
	}
	var out struct {
		Text      string `json:"text"`
		Cancelled bool   `json:"cancelled"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return "", fmt.Errorf("decode fork: %w", err)
	}
	return out.Text, nil
}

// GetForkMessages returns user messages that can be forked from.
func (c *Client) GetForkMessages(ctx context.Context) ([]ForkMessage, error) {
	data, err := c.Call(ctx, map[string]any{"type": "get_fork_messages"})
	if err != nil {
		return nil, err
	}
	var out struct {
		Messages []ForkMessage `json:"messages"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, fmt.Errorf("decode get_fork_messages: %w", err)
	}
	return out.Messages, nil
}

// GetCommands returns slash commands/skills discovered by Pi.
func (c *Client) GetCommands(ctx context.Context) ([]SlashCommand, error) {
	data, err := c.Call(ctx, map[string]any{"type": "get_commands"})
	if err != nil {
		return nil, err
	}
	var out struct {
		Commands []SlashCommand `json:"commands"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, fmt.Errorf("decode get_commands: %w", err)
	}
	return out.Commands, nil
}

// GetSessionStats returns token and message counts for the session.
func (c *Client) GetSessionStats(ctx context.Context) (SessionStats, error) {
	data, err := c.Call(ctx, map[string]any{"type": "get_session_stats"})
	if err != nil {
		return SessionStats{}, err
	}
	var stats SessionStats
	if err := json.Unmarshal(data, &stats); err != nil {
		return SessionStats{}, fmt.Errorf("decode get_session_stats: %w", err)
	}
	return stats, nil
}

// Close requests an orderly shutdown by closing stdin, then escalates to
// SIGTERM and SIGKILL if the process does not exit in time.
func (c *Client) Close() error {
	c.failAllPending()

	c.writeMu.Lock()
	_ = c.stdin.Close()
	c.writeMu.Unlock()

	select {
	case <-c.done:
		return nil
	case <-time.After(gracefulShutdownTimeout):
	}

	if c.cmd.Process != nil {
		_ = c.cmd.Process.Signal(syscall.SIGTERM)
	}
	select {
	case <-c.done:
		return nil
	case <-time.After(sigtermTimeout):
	}

	if c.cmd.Process != nil {
		_ = c.cmd.Process.Kill()
	}
	<-c.done
	return nil
}
