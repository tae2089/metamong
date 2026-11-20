package session

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/doodlincorp/metamong/internal/transcript"
)

const usagePath = "/hooks/metamongUsage"

type usageSink interface {
	AgentUsage(sessionID string, usage *Usage)
}

func (r *statusReporter) reportUsage(w http.ResponseWriter, req *http.Request) {
	sink, ok := r.sink.(usageSink)
	if ok {
		if body := readHookBody(w, req.Body); body != nil {
			if usage := parseUsage(body); usage != nil {
				sink.AgentUsage(r.sessionID, usage)
			}
		} else {
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

// Usage contains the reported context and account measurements for a session.
type Usage struct {
	Model   *StatusModel  `json:"model,omitempty"`
	Context *ContextUsage `json:"context_window,omitempty"`
	Rates   *RateUsage    `json:"rate_limits,omitempty"`
}

// StatusModel is the versioned model reported by the current Claude session.
type StatusModel struct {
	ID string `json:"id"`
}

// ContextUsage is the current fraction and token capacity of the context window.
type ContextUsage struct {
	Size int      `json:"context_window_size"`
	Used *float64 `json:"used_percentage,omitempty"`
}

// RateUsage holds independent account rate-limit windows reported by Claude.
type RateUsage struct {
	FiveHour *UsageWindow `json:"five_hour,omitempty"`
	SevenDay *UsageWindow `json:"seven_day,omitempty"`
}

// UsageWindow is the used percentage and optional reset time in Unix seconds.
type UsageWindow struct {
	Used  float64 `json:"used_percentage"`
	Reset int64   `json:"resets_at,omitempty"`
}

func parseUsage(data []byte) *Usage {
	var wire struct {
		Model   *StatusModel  `json:"model"`
		Context *ContextUsage `json:"context_window"`
		Rates   *struct {
			FiveHour *contextRate `json:"five_hour"`
			SevenDay *contextRate `json:"seven_day"`
		} `json:"rate_limits"`
	}
	if json.Unmarshal(data, &wire) != nil {
		return nil
	}
	usage := Usage{Context: wire.Context}
	if wire.Model != nil && transcript.IsClaudeModelID(wire.Model.ID) {
		usage.Model = wire.Model
	}
	if usage.Context != nil && (usage.Context.Size <= 0 || !validUsagePercent(usage.Context.Used)) {
		usage.Context = nil
	}
	if wire.Rates != nil {
		five, seven := wire.Rates.FiveHour.window(), wire.Rates.SevenDay.window()
		if five != nil || seven != nil {
			usage.Rates = &RateUsage{FiveHour: five, SevenDay: seven}
		}
	}
	if usage.Context == nil && usage.Rates == nil && usage.Model == nil {
		return nil
	}
	return &usage
}

type contextRate struct {
	Used  *float64 `json:"used_percentage"`
	Reset int64    `json:"resets_at"`
}

func validUsagePercent(used *float64) bool { return used != nil && *used >= 0 && *used <= 100 }

func (r *contextRate) window() *UsageWindow {
	if r == nil || !validUsagePercent(r.Used) {
		return nil
	}
	return &UsageWindow{Used: *r.Used, Reset: max(0, r.Reset)}
}

func statuslineCommand(baseURL string) (string, error) {
	if os.Getenv("METAMONG_CHAT_USAGE") != "1" {
		return "", nil
	}
	executable, err := os.Executable()
	if err != nil {
		return "", fmt.Errorf("resolve status line executable: %w", err)
	}
	quote := func(value string) string { return "'" + strings.ReplaceAll(value, "'", "'\"'\"'") + "'" }
	return quote(executable) + " --metamong-statusline " + quote(baseURL+usagePath), nil
}

// ForwardStatusline sends only validated usage fields from a Claude status line.
func ForwardStatusline(ctx context.Context, endpoint string, input io.Reader) error {
	u, err := url.Parse(endpoint)
	if err != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" || u.User != nil || u.Path != usagePath {
		return errors.New("invalid usage endpoint")
	}
	data, err := io.ReadAll(io.LimitReader(input, 1<<20))
	if err != nil {
		return fmt.Errorf("read usage: %w", err)
	}
	usage := parseUsage(data)
	if usage == nil {
		return nil
	}
	data, err = json.Marshal(usage)
	if err != nil {
		return fmt.Errorf("encode usage: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(data))
	if err != nil {
		return errors.New("build usage request")
	}
	req.Header.Set("Authorization", "Bearer "+os.Getenv(TokenEnv))
	client := http.Client{
		Timeout:       2 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	resp, err := client.Do(req)
	if err != nil {
		return errors.New("send usage request")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		return errors.New("usage request was rejected")
	}
	return nil
}
