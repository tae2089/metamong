package main

import (
	"context"
	"log/slog"
	"sync/atomic"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"

	"github.com/doodlincorp/metamong/internal/desktop"
)

// osNotifier adapts the Wails notification service to
// desktop.NotificationSender. It is not bound, so the WebView cannot call
// the Wails service directly.
type osNotifier struct {
	svc   *notifications.NotificationService
	ready atomic.Bool
}

func (o *osNotifier) Authorize() (bool, error) {
	if !o.ready.Load() {
		return false, desktop.ErrNotificationsUnavailable
	}
	allowed, err := o.svc.RequestNotificationAuthorization()
	if err != nil {
		// The frontend stays quiet for unavailable notifications, so keep
		// the cause here for diagnosis.
		slog.Warn("desktop notification authorization failed", "err", err)
	}
	return allowed, err
}

func (o *osNotifier) Send(id, title, body string) error {
	if !o.ready.Load() {
		return desktop.ErrNotificationsUnavailable
	}
	return o.svc.SendNotification(notifications.NotificationOptions{ID: id, Title: title, Body: body})
}

// notificationLifecycle starts and stops the Wails notification service. It
// has only lifecycle methods, so registering it binds nothing.
type notificationLifecycle struct{ n *osNotifier }

// ServiceStartup starts the notification center. A failure, such as running
// outside the app bundle in dev mode, leaves notifications off instead of
// stopping the app (spec §4.7).
//
//nolint:unparam // Wails requires the error result; a failure here must not stop the app.
func (l *notificationLifecycle) ServiceStartup(ctx context.Context, options application.ServiceOptions) error {
	if err := l.n.svc.ServiceStartup(ctx, options); err != nil {
		slog.Warn("desktop notifications disabled", "err", err)
		return nil
	}
	l.n.ready.Store(true)
	return nil
}

// ServiceShutdown stops the notification center if it started.
func (l *notificationLifecycle) ServiceShutdown() error {
	if !l.n.ready.Swap(false) {
		return nil
	}
	return l.n.svc.ServiceShutdown()
}
