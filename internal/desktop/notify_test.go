package desktop_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/doodlincorp/metamong/internal/desktop"
)

type sent struct{ id, title, body string }

// fakeSender records notifications like the macOS notification center.
type fakeSender struct {
	allowed  bool
	authErr  error
	sendErr  error
	sent     []sent
	askCount int
}

func (f *fakeSender) Authorize() (bool, error) {
	f.askCount++
	return f.allowed, f.authErr
}

func (f *fakeSender) Send(id, title, body string) error {
	if f.sendErr != nil {
		return f.sendErr
	}
	f.sent = append(f.sent, sent{id, title, body})
	return nil
}

func TestNotificationService_Notify_GivesEachNotificationItsOwnID(t *testing.T) {
	f := &fakeSender{allowed: true}
	n := desktop.NewNotificationService(f)
	for _, body := range []string{"Claude finished", "Claude is waiting"} {
		if err := n.Notify("Build fix", body); err != nil {
			t.Fatal(err)
		}
	}
	if len(f.sent) != 2 || f.sent[0].title != "Build fix" || f.sent[1].body != "Claude is waiting" {
		t.Fatalf("sent = %+v", f.sent)
	}
	if f.sent[0].id == "" || f.sent[0].id == f.sent[1].id {
		t.Fatalf("ids = %q %q", f.sent[0].id, f.sent[1].id)
	}
}

func TestNotificationService_Notify_RejectsTextItCannotShow(t *testing.T) {
	for name, tc := range map[string]struct{ title, body string }{
		"empty title":    {"", "body"},
		"empty body":     {"title", ""},
		"long title":     {strings.Repeat("x", 201), "body"},
		"long body":      {"title", strings.Repeat("x", 501)},
		"invalid UTF-8":  {"\xff", "body"},
		"control char":   {"title", "a\nb"},
		"bidi override":  {"a\u202eb", "body"},
		"escape in body": {"title", "a\x1b[31mb"},
	} {
		t.Run(name, func(t *testing.T) {
			f := &fakeSender{allowed: true}
			err := desktop.NewNotificationService(f).Notify(tc.title, tc.body)
			if !errors.Is(err, desktop.ErrInvalidText) || len(f.sent) != 0 {
				t.Fatalf("err = %v, sent = %+v", err, f.sent)
			}
		})
	}
}

func TestNotificationService_Notify_IsUnavailableWithoutPermission(t *testing.T) {
	for name, f := range map[string]*fakeSender{
		"denied":            {allowed: false},
		"no bundle":         {authErr: desktop.ErrNotificationsUnavailable},
		"authorize failure": {authErr: errors.New("center failed")},
	} {
		t.Run(name, func(t *testing.T) {
			err := desktop.NewNotificationService(f).Notify("title", "body")
			if !errors.Is(err, desktop.ErrNotificationsUnavailable) || len(f.sent) != 0 {
				t.Fatalf("err = %v, sent = %+v", err, f.sent)
			}
			if code := string(desktop.MarshalError(err)); !strings.Contains(code, `"notifications_unavailable"`) {
				t.Fatalf("marshaled = %s", code)
			}
		})
	}
}

func TestNotificationService_Notify_ReportsASendFailure(t *testing.T) {
	sendErr := errors.New("center failed")
	f := &fakeSender{allowed: true, sendErr: sendErr}
	err := desktop.NewNotificationService(f).Notify("title", "body")
	if !errors.Is(err, sendErr) || errors.Is(err, desktop.ErrNotificationsUnavailable) {
		t.Fatalf("err = %v, want the send failure", err)
	}
}
