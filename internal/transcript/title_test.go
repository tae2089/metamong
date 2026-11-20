package transcript

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestAITitleLineBecomesATitleMessage(t *testing.T) {
	var d decoder
	got := d.decode([]byte(`{"type":"ai-title","aiTitle":"  Fix the login redirect \n","sessionId":"s1"}`))
	if len(got) != 1 || got[0].Kind != KindTitle || got[0].Text != "Fix the login redirect" {
		t.Fatalf("messages = %+v", got)
	}
}

func TestEmptyAITitleLineIsSkipped(t *testing.T) {
	var d decoder
	if got := d.decode([]byte(`{"type":"ai-title","aiTitle":"  ","sessionId":"s1"}`)); got != nil {
		t.Fatalf("messages = %+v", got)
	}
}

func TestSplitTitle_TakesTheLastTitleOut(t *testing.T) {
	msgs := []Message{
		{ID: "t1", Kind: KindTitle, Text: "First"},
		{ID: "u1", Kind: KindText, Role: RoleUser, Text: "hi"},
		{ID: "t2", Kind: KindTitle, Text: "Second"},
	}

	rest, title := SplitTitle(msgs)

	if title != "Second" {
		t.Errorf("title = %q, want Second", title)
	}
	if len(rest) != 1 || rest[0].ID != "u1" {
		t.Errorf("rest = %+v, want only u1", rest)
	}
	if !slices.ContainsFunc(msgs, func(m Message) bool { return m.ID == "t1" }) {
		t.Errorf("SplitTitle changed its input: %+v", msgs)
	}
}

func TestSnapshot_LeavesTheAITitleOut(t *testing.T) {
	path := filepath.Join(t.TempDir(), "agent.jsonl")
	data := `{"type":"ai-title","aiTitle":"Sub task","sessionId":"s1"}` + "\n" +
		`{"type":"user","uuid":"u1","message":{"content":"hi"}}` + "\n"
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()

	got, err := Snapshot(file)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].ID != "u1:0" {
		t.Fatalf("messages = %+v, want only u1:0", got)
	}
}
