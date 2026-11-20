package transcript

import "testing"

func TestTextMessagesCarryTheirTime(t *testing.T) {
	var d decoder
	messages := decodeAll(&d,
		`{"type":"user","uuid":"u1","timestamp":"2026-11-20T10:00:00.250+09:00","message":{"content":"hello"}}`,
		`{"type":"assistant","uuid":"a1","timestamp":"2026-11-20T01:00:02.000Z","message":{"content":[{"type":"text","text":"hi"}]}}`,
		`{"type":"user","uuid":"u2","timestamp":"yesterday","message":{"content":"again"}}`,
		`{"type":"user","uuid":"u3","timestamp":"2026-11-20T01:00:03Z","message":{"content":[{"type":"text","text":"block"}]}}`,
		`{"type":"assistant","uuid":"a2","message":{"content":[{"type":"text","text":"no time"}]}}`,
	)
	want := map[string]string{
		"hello": "2026-11-20T01:00:00Z", "hi": "2026-11-20T01:00:02Z", "again": "",
		"block": "2026-11-20T01:00:03Z", "no time": "",
	}
	if len(messages) != len(want) {
		t.Fatalf("messages = %+v", messages)
	}
	for _, m := range messages {
		if m.At != want[m.Text] {
			t.Errorf("%q at = %q, want %q", m.Text, m.At, want[m.Text])
		}
	}
}
