package session

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestParseUsageDistinguishesZeroFromAbsent(t *testing.T) {
	usage := parseUsage([]byte(`{"context_window":{"context_window_size":200000,"used_percentage":0},"rate_limits":{"five_hour":{"used_percentage":21,"resets_at":1780000000},"seven_day":{"used_percentage":101}}}`))
	if usage == nil || usage.Context == nil || usage.Context.Used == nil || *usage.Context.Used != 0 ||
		usage.Rates == nil || usage.Rates.FiveHour == nil || usage.Rates.SevenDay != nil {
		t.Fatal("usage did not preserve zero and discard invalid or missing values")
	}
}

func TestParseUsageReportsModelBeforeFirstResponse(t *testing.T) {
	usage := parseUsage([]byte(`{"model":{"id":"claude-opus-5-5[1m]"}}`))
	if usage == nil || usage.Model == nil || usage.Model.ID != "claude-opus-5-5[1m]" {
		t.Fatal("status line omitted the observed model")
	}
}

func TestForwardStatuslineSendsOnlyUsageFields(t *testing.T) {
	payloads := make(chan map[string]json.RawMessage, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload map[string]json.RawMessage
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			http.Error(w, "bad usage", http.StatusBadRequest)
			return
		}
		payloads <- payload
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	input := strings.NewReader(`{"transcript_path":"/tmp/fixture.jsonl","model":{"id":"fixture"},"context_window":{"context_window_size":200000,"used_percentage":15}}`)
	if err := ForwardStatusline(t.Context(), server.URL+usagePath, input); err != nil {
		t.Fatal(err)
	}
	if payload := <-payloads; len(payload) != 1 || payload["context_window"] == nil {
		t.Fatal("forwarded fields other than context usage")
	}
}
