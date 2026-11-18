package session_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/doodlincorp/metamong/internal/session"
)

// transcriptSink records every transcript path a session reports.
type transcriptSink struct {
	paths chan string
}

func newTranscriptSink() *transcriptSink {
	return &transcriptSink{paths: make(chan string, 8)}
}

func (s *transcriptSink) TranscriptPath(_, path string) {
	s.paths <- path
}

// take returns the paths reported so far. A hook request is answered after
// the path is reported, so no wait is needed once the request returned.
func (s *transcriptSink) take() []string {
	var got []string
	for {
		select {
		case p := <-s.paths:
			got = append(got, p)
		default:
			return got
		}
	}
}

// claudeConfigDir points CLAUDE_CONFIG_DIR at a temp dir with a projects
// folder and returns the real path of that projects folder.
func claudeConfigDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("CLAUDE_CONFIG_DIR", dir)
	projects := filepath.Join(dir, "projects", "-Users-me--metamong")
	if err := os.MkdirAll(projects, 0o700); err != nil {
		t.Fatal(err)
	}
	resolved, err := filepath.EvalSymlinks(projects)
	if err != nil {
		t.Fatal(err)
	}
	return resolved
}

func startTranscriptSession(t *testing.T) (*sessionEnv, *transcriptSink) {
	t.Helper()
	sink := newTranscriptSink()
	env := startSession(t, "echo", func(c *session.Config) { c.Transcript = sink })
	return env, sink
}

func (e *sessionEnv) hookBody(t *testing.T, event, body string) {
	t.Helper()
	if err := e.postHook(t.Context(), e.hookURL(t, event), body); err != nil {
		t.Fatalf("hook %s: %v", event, err)
	}
}

// postHook sends one hook request. It is safe to call from any goroutine.
func (e *sessionEnv) postHook(ctx context.Context, url, body string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, strings.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+e.launcher.launched().Token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		return fmt.Errorf("status = %d, want 204", resp.StatusCode)
	}
	return nil
}

func pathBody(t *testing.T, p string) string {
	t.Helper()
	b, err := json.Marshal(map[string]any{"session_id": "x", "transcript_path": p, "prompt": "private"})
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestSession_Hooks_ReportTranscriptPathOnChange(t *testing.T) {
	projects := claudeConfigDir(t)
	env, sink := startTranscriptSession(t)
	first := filepath.Join(projects, "a.jsonl")
	second := filepath.Join(projects, "b.jsonl")
	if err := os.WriteFile(second, nil, 0o600); err != nil {
		t.Fatal(err)
	}

	env.hookBody(t, "UserPromptSubmit", pathBody(t, first)) // not created yet
	env.hookBody(t, "Stop", pathBody(t, first))
	env.hookBody(t, "UserPromptSubmit", pathBody(t, second))

	got := sink.take()
	want := []string{first, second}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("transcript paths = %q, want %q", got, want)
	}
	if st := env.status.next(t); st.status != session.StatusWorking {
		t.Errorf("status = %q, want working", st.status)
	}
}

func TestSession_Hooks_RejectBadTranscriptPaths(t *testing.T) {
	projects := claudeConfigDir(t)
	outside := t.TempDir()
	outsideFile := filepath.Join(outside, "x.jsonl")
	if err := os.WriteFile(outsideFile, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	linkFile := filepath.Join(projects, "link.jsonl")
	if err := os.Symlink(outsideFile, linkFile); err != nil {
		t.Fatal(err)
	}
	linkDir := filepath.Join(projects, "linkdir")
	if err := os.Symlink(outside, linkDir); err != nil {
		t.Fatal(err)
	}
	dirNamedJSONL := filepath.Join(projects, "d.jsonl")
	if err := os.Mkdir(dirNamedJSONL, 0o700); err != nil {
		t.Fatal(err)
	}

	cases := map[string]string{
		"relative":          `{"transcript_path":"projects/a.jsonl"}`,
		"not clean":         pathBody(t, projects+"/../"+filepath.Base(projects)+"/a.jsonl"),
		"wrong extension":   pathBody(t, filepath.Join(projects, "a.json")),
		"outside projects":  pathBody(t, outsideFile),
		"symlink file":      pathBody(t, linkFile),
		"symlink dir":       pathBody(t, filepath.Join(linkDir, "x.jsonl")),
		"missing dir":       pathBody(t, filepath.Join(projects, "nope", "a.jsonl")),
		"directory":         pathBody(t, dirNamedJSONL),
		"sibling of folder": pathBody(t, filepath.Dir(projects)+".jsonl"),
		"not a string":      `{"transcript_path":42}`,
		"nested only":       `{"x":{"transcript_path":"` + filepath.Join(projects, "a.jsonl") + `"}}`,
		"not JSON":          `transcript_path=` + filepath.Join(projects, "a.jsonl"),
		"body over 1 MiB":   `{"pad":"` + strings.Repeat("x", 1<<20) + `","transcript_path":"` + filepath.Join(projects, "a.jsonl") + `"}`,
		"empty body":        ``,
		"missing the field": `{"session_id":"x"}`,
	}
	for name, body := range cases {
		t.Run(name, func(t *testing.T) {
			env, sink := startTranscriptSession(t)
			env.hookBody(t, "UserPromptSubmit", body)
			if got := sink.take(); len(got) != 0 {
				t.Errorf("transcript paths = %q, want none", got)
			}
			if st := env.status.next(t); st.status != session.StatusWorking {
				t.Errorf("status = %q, want working even without a path", st.status)
			}
		})
	}
}

func TestSession_Hooks_NilTranscriptSinkStillReportsStatus(t *testing.T) {
	projects := claudeConfigDir(t)
	env := startSession(t, "echo")
	env.hookBody(t, "UserPromptSubmit", pathBody(t, filepath.Join(projects, "a.jsonl")))
	if st := env.status.next(t); st.status != session.StatusWorking {
		t.Errorf("status = %q, want working", st.status)
	}
}

func TestSession_Hooks_IgnoreTranscriptPathAfterExit(t *testing.T) {
	projects := claudeConfigDir(t)
	env, sink := startTranscriptSession(t)
	env.output.waitFor(t, "agent ready")
	if err := env.sess.Write([]byte("exit\n")); err != nil {
		t.Fatal(err)
	}
	waitExited(t, env.sess)

	env.hookBody(t, "UserPromptSubmit", pathBody(t, filepath.Join(projects, "a.jsonl")))
	if got := sink.take(); len(got) != 0 {
		t.Errorf("transcript paths after exit = %q, want none", got)
	}
}

func TestSession_Hooks_ReportPathAgainAfterChangingBack(t *testing.T) {
	projects := claudeConfigDir(t)
	env, sink := startTranscriptSession(t)
	a := filepath.Join(projects, "a.jsonl")
	b := filepath.Join(projects, "b.jsonl")

	env.hookBody(t, "UserPromptSubmit", pathBody(t, a))
	env.hookBody(t, "UserPromptSubmit", pathBody(t, b))
	env.hookBody(t, "UserPromptSubmit", pathBody(t, a))

	got := sink.take()
	want := []string{a, b, a}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("transcript paths = %q, want %q", got, want)
	}
}

func TestSession_Hooks_ReportResolvedPathOfLinkInsideProjects(t *testing.T) {
	projects := claudeConfigDir(t)
	env, sink := startTranscriptSession(t)
	target := filepath.Join(projects, "real.jsonl")
	if err := os.WriteFile(target, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(projects, "link.jsonl")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}

	env.hookBody(t, "UserPromptSubmit", pathBody(t, link))

	if got := sink.take(); len(got) != 1 || got[0] != target {
		t.Errorf("transcript paths = %q, want [%q]", got, target)
	}
}

func TestSession_Hooks_ConcurrentSamePathReportedOnce(t *testing.T) {
	projects := claudeConfigDir(t)
	env, sink := startTranscriptSession(t)
	url := env.hookURL(t, "PostToolUse")
	body := pathBody(t, filepath.Join(projects, "a.jsonl"))

	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			if err := env.postHook(t.Context(), url, body); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()

	if got := sink.take(); len(got) != 1 {
		t.Errorf("transcript paths = %q, want one", got)
	}
}

func TestAdmitTranscript(t *testing.T) {
	projects := claudeConfigDir(t)
	outsideFile := filepath.Join(t.TempDir(), "x.jsonl")
	if err := os.WriteFile(outsideFile, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	inside := filepath.Join(projects, "a.jsonl")

	got, err := session.AdmitTranscript(inside)
	if err != nil || got != inside {
		t.Fatalf("AdmitTranscript(inside) = %q, %v; want %q, nil", got, err, inside)
	}
	for name, p := range map[string]string{
		"relative":         "projects/a.jsonl",
		"wrong extension":  filepath.Join(projects, "a.json"),
		"outside projects": outsideFile,
	} {
		t.Run(name, func(t *testing.T) {
			_, err := session.AdmitTranscript(p)
			if !errors.Is(err, session.ErrTranscriptRejected) {
				t.Fatalf("AdmitTranscript() error = %v, want ErrTranscriptRejected", err)
			}
			if strings.Contains(err.Error(), p) {
				t.Fatalf("error %q holds the path", err)
			}
		})
	}
}
