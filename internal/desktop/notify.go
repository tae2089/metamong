package desktop

import (
	"errors"
	"fmt"
	"strconv"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"
)

// ErrNotificationsUnavailable means the app cannot show desktop
// notifications: the user did not allow them, or the app runs outside its
// bundle (spec §4.7).
var ErrNotificationsUnavailable = errors.New("desktop notifications are unavailable")

const (
	maxNotificationTitle = 200
	maxNotificationBody  = 500
)

// NotificationSender shows notifications through the operating system.
// The adapter over the Wails notification service in main satisfies it.
type NotificationSender interface {
	// Authorize asks for permission the first time and then reports it.
	Authorize() (bool, error)
	// Send shows one notification. A new id shows a new notification.
	Send(id, title, body string) error
}

// NotificationService is bound to the frontend. It shows a desktop
// notification with text the frontend chose (spec §4.7).
type NotificationService struct {
	sender NotificationSender
	prefix string
	seq    atomic.Uint64
}

// NewNotificationService returns a NotificationService that shows
// notifications through sender.
func NewNotificationService(sender NotificationSender) *NotificationService {
	return &NotificationService{
		sender: sender,
		prefix: "metamong-" + strconv.FormatInt(time.Now().UnixNano(), 36),
	}
}

// Notify shows one desktop notification. It fails with ErrInvalidText for
// text it cannot show and with ErrNotificationsUnavailable when the app
// cannot show notifications.
func (n *NotificationService) Notify(title, body string) error {
	if !notificationText(title, maxNotificationTitle) || !notificationText(body, maxNotificationBody) {
		return fmt.Errorf("%w: notification title or body", ErrInvalidText)
	}
	allowed, err := n.sender.Authorize()
	if err != nil {
		return fmt.Errorf("%w: %w", ErrNotificationsUnavailable, err)
	}
	if !allowed {
		return ErrNotificationsUnavailable
	}
	id := n.prefix + "-" + strconv.FormatUint(n.seq.Add(1), 10)
	if err := n.sender.Send(id, title, body); err != nil {
		return fmt.Errorf("send desktop notification: %w", err)
	}
	return nil
}

// notificationText reports whether s is 1 to limit bytes of UTF-8 without
// control or format characters, which could break or disguise the text.
func notificationText(s string, limit int) bool {
	if s == "" || len(s) > limit || !utf8.ValidString(s) {
		return false
	}
	for _, r := range s {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return false
		}
	}
	return true
}
