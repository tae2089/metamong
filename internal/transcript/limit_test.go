package transcript

import "testing"

const limitLine = `{"type":"assistant","uuid":"l1","timestamp":"2026-11-20T09:00:00Z","isApiErrorMessage":true,"error":"rate_limit","message":{"model":"<synthetic>","content":[{"type":"text","text":"You've hit your 5-hour limit · resets 6:10pm (Asia/Seoul)"}]}}`

func TestUsageLimitLineBecomesALimitNotice(t *testing.T) {
	var d decoder
	got := d.decode([]byte(limitLine))
	if len(got) != 1 {
		t.Fatalf("got %d messages, want 1", len(got))
	}
	m := got[0]
	if m.Kind != KindLimit || m.Role != RoleAssistant || m.ID != "l1:0" {
		t.Fatalf("message = %+v", m)
	}
	if m.Text != "You've hit your 5-hour limit · resets 6:10pm (Asia/Seoul)" || m.At != "2026-11-20T09:00:00Z" {
		t.Fatalf("text/at = %q/%q", m.Text, m.At)
	}
}

func TestOtherAPIErrorsStayAnswers(t *testing.T) {
	var d decoder
	got := d.decode([]byte(`{"type":"assistant","uuid":"e1","isApiErrorMessage":true,"error":"server_error","message":{"model":"<synthetic>","content":[{"type":"text","text":"API Error: Connection refused"}]}}`))
	if len(got) != 1 || got[0].Kind != KindText {
		t.Fatalf("messages = %+v", got)
	}
}

func TestRateLimitWordWithoutTheAPIErrorFlagStaysAnAnswer(t *testing.T) {
	var d decoder
	got := d.decode([]byte(`{"type":"assistant","uuid":"a1","error":"rate_limit","message":{"content":[{"type":"text","text":"rate limits explained"}]}}`))
	if len(got) != 1 || got[0].Kind != KindText {
		t.Fatalf("messages = %+v", got)
	}
}
