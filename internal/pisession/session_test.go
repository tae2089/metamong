package pisession_test

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tae2089/metamong/internal/pirpc"
	"github.com/tae2089/metamong/internal/pisession"
	"github.com/tae2089/metamong/internal/surface"
	"github.com/tae2089/metamong/internal/toolapi"
)

func TestHelperSessionPi(_ *testing.T) {
	if os.Getenv("GO_WANT_SESSION_PI") != "1" {
		return
	}
	apiURL := os.Getenv("METAMONG_API_URL")
	apiToken := os.Getenv("METAMONG_API_TOKEN")
	reader := bufio.NewReader(os.Stdin)
	writeLine := func(v any) {
		b, _ := json.Marshal(v)
		_, _ = os.Stdout.Write(append(b, '\n'))
	}
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 {
			trimmed := strings.TrimRight(string(line), "\r\n")
			if trimmed == "" {
				continue
			}
			var raw map[string]any
			if json.Unmarshal([]byte(trimmed), &raw) != nil {
				continue
			}
			typ, _ := raw["type"].(string)
			id, _ := raw["id"].(string)
			switch typ {
			case "get_state":
				writeLine(map[string]any{
					"id": id, "type": "response", "command": "get_state", "success": true,
					"data": map[string]any{
						"sessionId": "pi-sess-1", "sessionFile": "/tmp/pi-sess-1.jsonl",
						"thinkingLevel": "low",
					},
				})
			case "prompt":
				writeLine(map[string]any{
					"id": id, "type": "response", "command": "prompt", "success": true,
					"data": map[string]any{"disposition": "started"},
				})
				writeLine(map[string]any{"type": "agent_start"})
				// Simulate the embedded extension calling Metamong's local tool API.
				req, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, apiURL+"/api/render_ui", strings.NewReader(
					`{"surface_id":"c1","kind":"vega-lite","payload":{"mark":"bar","data":{"values":[{"x":1}]}}}`,
				))
				req.Header.Set("Authorization", "Bearer "+apiToken)
				resp, herr := http.DefaultClient.Do(req)
				if herr == nil {
					_ = resp.Body.Close()
				}
				writeLine(map[string]any{"type": "agent_settled", "aborted": false})
			default:
				writeLine(map[string]any{
					"id": id, "type": "response", "command": typ, "success": true, "data": map[string]any{},
				})
			}
		}
		if err != nil {
			break
		}
	}
	//nolint:revive // helper subprocess exits cleanly without printing test harness footer
	os.Exit(0)
}

type fakeLauncher struct {
	mu      sync.Mutex
	lastCfg pisession.LaunchConfig
}

func (f *fakeLauncher) Command(cfg pisession.LaunchConfig) (*exec.Cmd, error) {
	f.mu.Lock()
	f.lastCfg = cfg
	f.mu.Unlock()
	cmd := exec.CommandContext(context.Background(), os.Args[0], "-test.run=TestHelperSessionPi", "--")
	cmd.Env = append(os.Environ(),
		"GO_WANT_SESSION_PI=1",
		"METAMONG_API_URL="+cfg.APIURL,
		"METAMONG_API_TOKEN="+cfg.APIToken,
		"METAMONG_PERMISSION_MODE="+cfg.PermissionMode,
	)
	return cmd, nil
}

type memRenderer struct {
	store *surface.Store
}

func (m *memRenderer) Render(s surface.Surface) (surface.Surface, surface.Status, error) {
	return m.store.Upsert(s)
}

type sinkRecorder struct {
	mu       sync.Mutex
	statuses []pisession.Status
	doneCh   chan pisession.Status
}

func (s *sinkRecorder) OnStatus(_ string, st pisession.Status) {
	s.mu.Lock()
	s.statuses = append(s.statuses, st)
	s.mu.Unlock()
	if st == pisession.StatusDone || st == pisession.StatusExited {
		select {
		case s.doneCh <- st:
		default:
		}
	}
}

func (s *sinkRecorder) OnEvent(_ string, _ pirpc.Event)                    {}
func (s *sinkRecorder) OnExtensionUI(_ string, _ pirpc.ExtensionUIRequest) {}

func TestSession_StartPromptRenderAndClose(t *testing.T) {
	store := surface.NewStore()
	launcher := &fakeLauncher{}
	sink := &sinkRecorder{doneCh: make(chan pisession.Status, 4)}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	sess, err := pisession.Start(ctx, pisession.Config{
		ID:             "tab-1",
		Dir:            t.TempDir(),
		SessionDir:     t.TempDir(),
		PermissionMode: "auto",
		Renderer:       &memRenderer{store: store},
		Inputs:         toolapi.NewInputs(nil),
		Launcher:       launcher,
		Sink:           sink,
	})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}

	// Verify embedded extension file was written with 0600 permissions.
	extPath := launcher.lastCfg.ExtensionPath
	info, err := os.Stat(extPath)
	if err != nil {
		t.Fatalf("stat extPath: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("extPath mode = %o, want 0600", info.Mode().Perm())
	}

	if _, err := sess.Prompt(ctx, "draw chart", nil, ""); err != nil {
		t.Fatalf("Prompt: %v", err)
	}

	select {
	case st := <-sink.doneCh:
		if st != pisession.StatusDone {
			t.Fatalf("status = %q, want done", st)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for StatusDone")
	}

	list := store.List()
	if len(list) != 1 || list[0].ID != "c1" {
		t.Fatalf("rendered surfaces = %+v, want [c1]", list)
	}

	if err := sess.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if _, err := os.Stat(extPath); !os.IsNotExist(err) {
		t.Fatalf("extPath still exists after Close: %v", err)
	}
}
