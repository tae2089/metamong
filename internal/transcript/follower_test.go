package transcript_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/doodlincorp/metamong/internal/transcript"
)

const (
	testInterval = time.Millisecond
	waitBatch    = 2 * time.Second
	quietPeriod  = 50 * time.Millisecond
)

// follower runs a Follower until the test ends and collects its batches.
type follower struct {
	f       *transcript.Follower
	batches chan transcript.Batch
}

func startFollower(t *testing.T) *follower {
	t.Helper()
	return startFollowerWithInterval(t, testInterval)
}

func startFollowerWithInterval(t *testing.T, interval time.Duration) *follower {
	t.Helper()
	batches := make(chan transcript.Batch, 64)
	f := transcript.NewFollower(interval, func(b transcript.Batch) { batches <- b })
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		f.Run(ctx)
	}()
	t.Cleanup(func() {
		cancel()
		<-done
	})
	return &follower{f: f, batches: batches}
}

func TestFollowerReceivesAppendedRecordBetweenPolls(t *testing.T) {
	file := filepath.Join(t.TempDir(), "session.jsonl")
	if err := os.WriteFile(file, []byte(userText(t, "1", "first")), 0o600); err != nil {
		t.Fatal(err)
	}
	fl := startFollowerWithInterval(t, time.Hour)
	fl.f.SetPath(file)
	fl.next(t)
	handle, err := os.OpenFile(file, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, writeErr := handle.WriteString(userText(t, "2", "second"))
	closeErr := handle.Close()
	if writeErr != nil || closeErr != nil {
		t.Fatalf("append record: %v, %v", writeErr, closeErr)
	}
	batch := fl.next(t)
	if len(batch.Messages) != 1 || batch.Messages[0].Text != "second" {
		t.Fatalf("unexpected append batch: %+v", batch)
	}
}

func (fl *follower) next(t *testing.T) transcript.Batch {
	t.Helper()
	select {
	case b := <-fl.batches:
		return b
	case <-time.After(waitBatch):
		t.Fatal("no batch")
		return transcript.Batch{}
	}
}

func (fl *follower) quiet(t *testing.T) {
	t.Helper()
	select {
	case b := <-fl.batches:
		t.Fatalf("unexpected batch %+v", b)
	case <-time.After(quietPeriod):
	}
}

func jsonLine(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b) + "\n"
}

func userText(t *testing.T, uuid, text string) string {
	t.Helper()
	return jsonLine(t, map[string]any{
		"type": "user", "uuid": uuid,
		"message": map[string]any{"role": "user", "content": text},
	})
}

func assistant(t *testing.T, uuid string, blocks ...map[string]any) string {
	t.Helper()
	return jsonLine(t, map[string]any{
		"type": "assistant", "uuid": uuid,
		"message": map[string]any{"role": "assistant", "content": blocks},
	})
}

func toolResult(t *testing.T, uuid, toolUseID string, isError bool) string {
	t.Helper()
	return jsonLine(t, map[string]any{
		"type": "user", "uuid": uuid,
		"message": map[string]any{"role": "user", "content": []map[string]any{{
			"type": "tool_result", "tool_use_id": toolUseID, "is_error": isError, "content": "secret output",
		}}},
	})
}

func textBlock(text string) map[string]any { return map[string]any{"type": "text", "text": text} }

func toolUse(id, name string) map[string]any {
	return map[string]any{"type": "tool_use", "id": id, "name": name, "input": map[string]any{"cmd": "secret input"}}
}

func writeFile(t *testing.T, path string, lines ...string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(strings.Join(lines, "")), 0o600); err != nil {
		t.Fatal(err)
	}
}

func appendFile(t *testing.T, path, data string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString(data); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}

// view is a message without its ID, for comparing content.
type view struct {
	Role, Kind, Text, ToolName string
	IsError                    bool
}

func views(ms []transcript.Message) []view {
	out := make([]view, 0, len(ms))
	for _, m := range ms {
		out = append(out, view{m.Role, m.Kind, m.Text, m.ToolName, m.IsError})
	}
	return out
}

func wantBatch(t *testing.T, got transcript.Batch, replace bool, want ...view) {
	t.Helper()
	if got.Replace != replace {
		t.Errorf("Batch.Replace got = %v, want %v", got.Replace, replace)
	}
	if v := views(got.Messages); !reflect.DeepEqual(v, append([]view{}, want...)) {
		t.Errorf("Batch.Messages got = %+v, want %+v", v, want)
	}
}

func TestFollower_Run_ReadsExistingFileAsReplace(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.jsonl")
	writeFile(t, path,
		userText(t, "u1", "hello"),
		assistant(t, "a1", textBlock("hi"), toolUse("t1", "Bash")),
	)
	fl := startFollower(t)
	fl.f.SetPath(path)

	wantBatch(t, fl.next(t), true,
		view{Role: "user", Kind: "text", Text: "hello"},
		view{Role: "assistant", Kind: "text", Text: "hi"},
		view{Role: "assistant", Kind: "tool", ToolName: "Bash"},
	)
}

func TestFollower_Run_AppendsNewLines(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.jsonl")
	writeFile(t, path, userText(t, "u1", "hello"))
	fl := startFollower(t)
	fl.f.SetPath(path)
	fl.next(t)

	appendFile(t, path, assistant(t, "a1", textBlock("hi")))

	wantBatch(t, fl.next(t), false, view{Role: "assistant", Kind: "text", Text: "hi"})
}

func TestFollower_Run_WaitsForLineEnd(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.jsonl")
	writeFile(t, path)
	fl := startFollower(t)
	fl.f.SetPath(path)
	wantBatch(t, fl.next(t), true)

	line := userText(t, "u1", "hello")
	appendFile(t, path, line[:10])
	fl.quiet(t)
	appendFile(t, path, line[10:])

	wantBatch(t, fl.next(t), false, view{Role: "user", Kind: "text", Text: "hello"})
}

func TestFollower_Run_SkipsLinesThatAreNotChatMessages(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.jsonl")
	long := userText(t, "big", strings.Repeat("x", 1<<20))
	writeFile(t, path,
		"not json\n",
		long,
		jsonLine(t, map[string]any{"type": "api-request-blob", "uuid": "b1", "message": map[string]any{"content": "blob"}}),
		jsonLine(t, map[string]any{"type": "summary", "uuid": "s1", "summary": "x"}),
		jsonLine(t, map[string]any{"type": "user", "uuid": "m1", "isMeta": true, "message": map[string]any{"content": "meta"}}),
		userText(t, "c1", "<command-name>/clear</command-name>"),
		userText(t, "c2", "<local-command-stdout>ok</local-command-stdout>"),
		jsonLine(t, map[string]any{"type": "user", "message": map[string]any{"content": "no uuid"}}),
		assistant(t, "th", map[string]any{"type": "thinking", "thinking": "", "signature": "sig"}),
		toolResult(t, "r0", "unknown", false),
		toolResult(t, "r9", "outside the window", true),
		userText(t, "u1", "kept"),
	)
	fl := startFollower(t)
	fl.f.SetPath(path)

	wantBatch(t, fl.next(t), true, view{Role: "user", Kind: "text", Text: "kept"})
}

func TestFollower_Run_ReadsThinkingText(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.jsonl")
	writeFile(t, path, assistant(t, "a1",
		map[string]any{"type": "thinking", "thinking": "", "signature": "sig"},
		map[string]any{"type": "thinking", "thinking": "  \n", "signature": "sig"},
		map[string]any{"type": "thinking", "thinking": "check the tests first", "signature": "sig"},
		map[string]any{"type": "redacted_thinking", "data": "opaque"},
		textBlock("done"),
	))
	fl := startFollower(t)
	fl.f.SetPath(path)

	wantBatch(t, fl.next(t), true,
		view{Role: "assistant", Kind: "thinking", Text: "check the tests first"},
		view{Role: "assistant", Kind: "text", Text: "done"},
	)
}

func TestFollower_Run_ShortensLongThinking(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.jsonl")
	writeFile(t, path, assistant(t, "a1",
		map[string]any{"type": "thinking", "thinking": strings.Repeat("가", 10000), "signature": "sig"},
	))
	fl := startFollower(t)
	fl.f.SetPath(path)

	b := fl.next(t)
	if len(b.Messages) != 1 {
		t.Fatalf("messages = %d, want 1", len(b.Messages))
	}
	got := b.Messages[0].Text
	if len(got) > 16<<10 || !strings.HasSuffix(got, "…") || !utf8.ValidString(got) {
		t.Errorf("thinking text: %d bytes, ends %q, valid UTF-8 %v; want at most 16 KiB ending with …",
			len(got), got[len(got)-3:], utf8.ValidString(got))
	}
}

func TestFollower_Run_ReadsUserTextBlocks(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.jsonl")
	writeFile(t, path, jsonLine(t, map[string]any{
		"type": "user", "uuid": "u1",
		"message": map[string]any{"content": []map[string]any{textBlock("one"), textBlock("two")}},
	}))
	fl := startFollower(t)
	fl.f.SetPath(path)

	b := fl.next(t)
	wantBatch(t, b, true,
		view{Role: "user", Kind: "text", Text: "one"},
		view{Role: "user", Kind: "text", Text: "two"},
	)
	if len(b.Messages) == 2 && b.Messages[0].ID == b.Messages[1].ID {
		t.Errorf("Message.ID got = %q twice, want distinct IDs per block", b.Messages[0].ID)
	}
}

func TestFollower_Run_ReadsOnlyLast2MiB(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.jsonl")
	const window = 2 << 20
	cut := userText(t, "cut", "starts exactly at the window")
	last := userText(t, "last", "last")
	filler := func(n int) string {
		// {"type":"progress","p":""}\n is 27 bytes before padding.
		return `{"type":"progress","p":"` + strings.Repeat("x", n-27) + "\"}\n"
	}
	rest := window - len(cut) - len(last)
	var tail strings.Builder
	tail.WriteString(cut)
	for rest > 0 {
		n := min(rest, 4096)
		if rest-n > 0 && rest-n < 64 {
			n -= 64
		}
		tail.WriteString(filler(n))
		rest -= n
	}
	tail.WriteString(last)
	writeFile(t, path,
		userText(t, "first", "before the window"),
		filler(4096),
		"garbage before the cut ", // same line as cut: the window starts mid-line
		tail.String(),
	)
	fl := startFollower(t)
	fl.f.SetPath(path)

	wantBatch(t, fl.next(t), true, view{Role: "user", Kind: "text", Text: "last"})
}

func TestFollower_Run_KeepsWholeFirstLineAtWindowStart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.jsonl")
	const window = 2 << 20
	first := userText(t, "first", "first in window")
	pad := `{"type":"progress","p":"` + strings.Repeat("x", window-len(first)-27) + "\"}\n"
	writeFile(t, path, userText(t, "before", "before"), first, pad)
	fl := startFollower(t)
	fl.f.SetPath(path)

	wantBatch(t, fl.next(t), true, view{Role: "user", Kind: "text", Text: "first in window"})
}

func TestFollower_Run_RereadsWhenFileChanges(t *testing.T) {
	tests := []struct {
		name   string
		change func(t *testing.T, path string)
	}{
		{"shrunk", func(t *testing.T, path string) {
			t.Helper()
			writeFile(t, path, userText(t, "n1", "new"))
		}},
		{"replaced", func(t *testing.T, path string) {
			t.Helper()
			tmp := path + ".tmp"
			writeFile(t, tmp, userText(t, "o1", strings.Repeat("o", 100)), userText(t, "n1", "new"))
			if err := os.Rename(tmp, path); err != nil {
				t.Fatal(err)
			}
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "a.jsonl")
			writeFile(t, path, userText(t, "o1", strings.Repeat("o", 100)))
			fl := startFollower(t)
			fl.f.SetPath(path)
			fl.next(t)

			tt.change(t, path)

			// A poll between truncating and writing may see the empty file
			// first, so read until "new" arrives.
			b := fl.next(t)
			if !b.Replace {
				t.Fatalf("Batch.Replace got = false, want true (messages %+v)", views(b.Messages))
			}
			for {
				if v := views(b.Messages); len(v) > 0 && v[len(v)-1].Text == "new" {
					return
				}
				b = fl.next(t)
			}
		})
	}
}

func TestFollower_SetPath_SwitchesFile(t *testing.T) {
	dir := t.TempDir()
	a := filepath.Join(dir, "a.jsonl")
	b := filepath.Join(dir, "b.jsonl")
	writeFile(t, a, userText(t, "a1", "from a"))
	writeFile(t, b, userText(t, "b1", "from b"))
	fl := startFollower(t)
	fl.f.SetPath(a)
	fl.next(t)

	fl.f.SetPath(b)

	wantBatch(t, fl.next(t), true, view{Role: "user", Kind: "text", Text: "from b"})
	appendFile(t, a, userText(t, "a2", "late a"))
	fl.quiet(t)
}

func TestFollower_Run_MissingFileClearsThenReadsWhenCreated(t *testing.T) {
	dir := t.TempDir()
	a := filepath.Join(dir, "a.jsonl")
	writeFile(t, a, userText(t, "a1", "from a"))
	fl := startFollower(t)
	fl.f.SetPath(a)
	fl.next(t)

	b := filepath.Join(dir, "b.jsonl")
	fl.f.SetPath(b)
	wantBatch(t, fl.next(t), true)
	fl.quiet(t)

	writeFile(t, b, userText(t, "b1", "from b"))
	wantBatch(t, fl.next(t), false, view{Role: "user", Kind: "text", Text: "from b"})
}

func TestFollower_Run_DoesNotFollowSymlink(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "target.jsonl")
	writeFile(t, target, userText(t, "x1", "via link"))
	link := filepath.Join(dir, "link.jsonl")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	fl := startFollower(t)
	fl.f.SetPath(link)

	wantBatch(t, fl.next(t), true)
	fl.quiet(t)
}

func TestFollower_Run_MarksFailedTool(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.jsonl")
	writeFile(t, path,
		assistant(t, "a1", toolUse("t1", "Bash")),
		assistant(t, "a2", toolUse("t2", "Read")),
		toolResult(t, "r2", "t2", true),
	)
	fl := startFollower(t)
	fl.f.SetPath(path)
	first := fl.next(t)
	wantBatch(t, first, true,
		view{Role: "assistant", Kind: "tool", ToolName: "Bash"},
		view{Role: "assistant", Kind: "tool", ToolName: "Read", IsError: true},
	)

	appendFile(t, path, toolResult(t, "r1", "t1", true))

	b := fl.next(t)
	wantBatch(t, b, false, view{Role: "assistant", Kind: "tool", ToolName: "Bash", IsError: true})
	if len(b.Messages) == 1 && len(first.Messages) > 0 && b.Messages[0].ID != first.Messages[0].ID {
		t.Errorf("Message.ID got = %q, want %q (same tool message)", b.Messages[0].ID, first.Messages[0].ID)
	}
}

func TestFollower_Run_MarksSuccessfulToolWithoutShowingOutput(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.jsonl")
	writeFile(t, path, assistant(t, "a1", toolUse("t1", "Bash")))
	fl := startFollower(t)
	fl.f.SetPath(path)
	fl.next(t)

	appendFile(t, path, toolResult(t, "r1", "t1", false))

	batch := fl.next(t)
	wantBatch(t, batch, false, view{Role: "assistant", Kind: "tool", ToolName: "Bash"})
	if len(batch.Messages) == 1 && !batch.Messages[0].Completed {
		t.Error("tool result did not mark the tool complete")
	}
}

func TestFollower_Run_SameIDsAfterReread(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.jsonl")
	content := []string{userText(t, "u1", "hello"), assistant(t, "a1", textBlock("hi"), toolUse("t1", "Bash"))}
	writeFile(t, path, content...)
	fl := startFollower(t)
	fl.f.SetPath(path)
	first := fl.next(t)

	tmp := path + ".tmp"
	writeFile(t, tmp, content...)
	if err := os.Rename(tmp, path); err != nil {
		t.Fatal(err)
	}
	second := fl.next(t)

	ids := func(ms []transcript.Message) []string {
		out := make([]string, 0, len(ms))
		for _, m := range ms {
			out = append(out, m.ID)
		}
		return out
	}
	if !reflect.DeepEqual(ids(first.Messages), ids(second.Messages)) {
		t.Errorf("IDs after reread got = %q, want %q", ids(second.Messages), ids(first.Messages))
	}
}

func TestFollower_Run_StopsOnCancel(t *testing.T) {
	f := transcript.NewFollower(testInterval, func(transcript.Batch) {})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		f.Run(ctx)
	}()
	cancel()
	select {
	case <-done:
	case <-time.After(waitBatch):
		t.Fatal("Run did not return after cancel")
	}
}

func TestFollower_SetPath_Concurrent(t *testing.T) {
	dir := t.TempDir()
	a := filepath.Join(dir, "a.jsonl")
	b := filepath.Join(dir, "b.jsonl")
	writeFile(t, a, userText(t, "a1", "from a"))
	writeFile(t, b, userText(t, "b1", "from b"))
	fl := startFollower(t)

	var wg sync.WaitGroup
	for i := range 8 {
		wg.Go(func() {
			if i%2 == 0 {
				fl.f.SetPath(a)
			} else {
				fl.f.SetPath(b)
			}
		})
	}
	wg.Wait()
	fl.f.SetPath(b)

	deadline := time.After(waitBatch)
	for {
		select {
		case got := <-fl.batches:
			if got.Replace && len(got.Messages) == 1 && got.Messages[0].Text == "from b" {
				return
			}
		case <-deadline:
			t.Fatal("no batch for the last path")
		}
	}
}

func TestFollower_Run_RefusesFilesThatAreNotRegular(t *testing.T) {
	dir := t.TempDir()
	fifo := filepath.Join(dir, "fifo.jsonl")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Fatal(err)
	}
	sub := filepath.Join(dir, "dir.jsonl")
	if err := os.Mkdir(sub, 0o700); err != nil {
		t.Fatal(err)
	}
	ok := filepath.Join(dir, "ok.jsonl")
	writeFile(t, ok, userText(t, "o1", "regular"))
	fl := startFollower(t)

	for _, p := range []string{fifo, sub} {
		fl.f.SetPath(p)
		wantBatch(t, fl.next(t), true)
		fl.quiet(t)
	}
	// Run is not stuck on the FIFO.
	fl.f.SetPath(ok)
	wantBatch(t, fl.next(t), true, view{Role: "user", Kind: "text", Text: "regular"})
}

func TestMessage_JSONKeys(t *testing.T) {
	b, err := json.Marshal(transcript.Message{ID: "u:0", Role: "assistant", Kind: "tool", ToolName: "Bash", IsError: true})
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	want := []string{"id", "is_error", "kind", "role", "text", "tool_name"}
	if !slices.Equal(keys, want) {
		t.Errorf("json.Marshal(Message) keys got = %q, want %q", keys, want)
	}
}
