package uierr_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"testing"

	"github.com/doodlincorp/metamong/internal/uierr"
)

func TestCause_CodeAndParamsSurviveWrapping(t *testing.T) {
	err := fmt.Errorf("run api: %w", uierr.New("api_http_status", "api request failed").With("status", 502))

	var got map[string]any
	if e := json.Unmarshal(uierr.Cause(err), &got); e != nil {
		t.Fatalf("Cause() is not JSON: %v", e)
	}
	if got["code"] != "api_http_status" || got["status"] != float64(502) {
		t.Errorf("Cause() got = %v, want code api_http_status and status 502", got)
	}
}

func TestCause_PlainErrorHasNoCause(t *testing.T) {
	if got := uierr.Cause(errors.New("plain")); got != nil {
		t.Errorf("Cause() got = %s, want nil", got)
	}
}

func TestNew_MessageIsTheEnglishText(t *testing.T) {
	if got := uierr.New("busy", "agent is busy").Error(); got != "agent is busy" {
		t.Errorf("Error() got = %q, want %q", got, "agent is busy")
	}
}

func TestWith_DoesNotChangeTheOriginal(t *testing.T) {
	base := uierr.New("too_long", "argument too long")
	_ = base.With("limit", 10)

	var got map[string]any
	_ = json.Unmarshal(uierr.Cause(base), &got)
	if _, ok := got["limit"]; ok {
		t.Errorf("Cause(base) got = %v, want no limit", got)
	}
}
