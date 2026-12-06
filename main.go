// Command metamong is a desktop canvas where a Pi AI agent renders live UI and charts.
package main

import (
	"context"
	"embed"
	"log"
	"log/slog"
	"os"
	"path/filepath"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"

	"github.com/tae2089/metamong/internal/canvas"
	"github.com/tae2089/metamong/internal/desktop"
	"github.com/tae2089/metamong/internal/mod"
	"github.com/tae2089/metamong/internal/pisession"
	"github.com/tae2089/metamong/internal/sessionstore"
	"github.com/tae2089/metamong/internal/settings"
	"github.com/tae2089/metamong/internal/workdir"
)

//go:embed all:frontend/dist
var assets embed.FS

//go:embed build/appicon.png
var appIcon []byte

const shutdownTimeout = 15 * time.Second

func main() {
	if err := runApp(); err != nil {
		log.Fatal(err)
	}
}

func openAttachments(dir string) (*desktop.AttachmentRoot, func()) {
	root, err := desktop.OpenWorkAttachments(dir)
	if err != nil {
		slog.Warn("open attachment folder", "err", err)
		return nil, func() {}
	}
	return root, func() {
		if err := root.Close(); err != nil {
			slog.Warn("remove attachment folder", "err", err)
		}
	}
}

func runApp() error {
	application.RegisterEvent[canvas.SurfaceChanged](canvas.EventSurfaceChanged)
	application.RegisterEvent[desktop.AgentStatus](desktop.EventAgentStatus)
	application.RegisterEvent[desktop.InputClosed](desktop.EventInputClosed)
	application.RegisterEvent[desktop.ChatMessages](desktop.EventChatMessages)
	application.RegisterEvent[string](desktop.EventPermissionsChanged)
	application.RegisterEvent[desktop.SessionInfo](desktop.EventSessionChanged)
	application.RegisterEvent[desktop.FormSubmit](desktop.EventFormSubmit)
	application.RegisterEvent[desktop.FormCancel](desktop.EventFormCancel)
	application.RegisterEvent[desktop.FormRejected](desktop.EventFormRejected)
	application.RegisterEvent[[]mod.StatusView](mod.EventModChanged)

	liveDir, liveCanvasSend := liveCheckEnv()
	dir := liveDir
	if dir == "" {
		var err error
		dir, err = workdir.Default()
		if err != nil {
			return err
		}
	}

	var ctrl *desktop.Controller
	var modMgr *mod.Manager
	attachments, closeAttachments := openAttachments(dir)

	app := application.New(application.Options{
		Name:        "Metamong",
		Description: "Live UI canvas for Pi AI agents",
		Icon:        appIcon,
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
		OnShutdown: func() {
			if modMgr != nil {
				modMgr.Close()
			}
			ctx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
			defer cancel()
			if err := ctrl.Close(ctx); err != nil {
				slog.Error("close agent sessions", "err", err)
			}
			closeAttachments()
		},
	})

	configDir, configErr := os.UserConfigDir()
	piSessionDir := ""
	apiPath := ""
	settingsPath := ""
	switch {
	case liveDir != "":
		piSessionDir = filepath.Join(liveDir, "pi-sessions")
		apiPath = filepath.Join(liveDir, "canvas-api.json")
		settingsPath = filepath.Join(liveDir, "settings.json")
	case configErr == nil:
		piSessionDir = filepath.Join(configDir, "metamong", "pi-sessions")
		apiPath = filepath.Join(configDir, "metamong", "canvas-api.json")
		settingsPath = filepath.Join(configDir, "metamong", "settings.json")
	default:
		slog.Warn("user config directory unavailable")
	}

	settingsStore, err := settings.Open(settingsPath, dir)
	if err != nil {
		slog.Warn("load settings", "err", err)
		settingsStore, _ = settings.Open("", dir)
	}

	var saved desktop.Saver
	var records []sessionstore.Record
	if liveDir == "" {
		saved, records = openSaved()
	}

	ctrl = desktop.NewController(desktop.Config{
		Launcher:    pisession.PiCLI{},
		Emitter:     app.Event,
		Dir:         dir,
		SessionDir:  piSessionDir,
		Saver:       saved,
		Attachments: attachments,
		Settings:    settingsStore,
	})
	if err := ctrl.Restore(records); err != nil {
		slog.Warn("restore saved sessions", "err", err)
	}

	app.RegisterService(application.NewServiceWithOptions(canvas.NewService(ctrl), application.ServiceOptions{
		MarshalError: desktop.MarshalError,
	}))
	api, err := canvas.LoadAPI(ctrl, apiPath)
	if err != nil {
		slog.Warn("canvas API disabled", "err", err)
	}
	app.RegisterService(application.NewServiceWithOptions(api, application.ServiceOptions{
		MarshalError: desktop.MarshalError,
	}))
	app.RegisterService(application.NewServiceWithOptions(ctrl.Sessions(), application.ServiceOptions{
		MarshalError: desktop.MarshalError,
	}))

	modMgr = openMods(liveDir, configDir, configErr, api, ctrl, app.Event)
	app.RegisterService(application.NewServiceWithOptions(modMgr.Service(), application.ServiceOptions{
		MarshalError: desktop.MarshalError,
	}))
	app.RegisterService(application.NewServiceWithOptions(settingsStore.Service(), application.ServiceOptions{
		MarshalError: desktop.MarshalError,
	}))

	notifier := &osNotifier{svc: notifications.New()}
	app.RegisterService(application.NewService(&notificationLifecycle{n: notifier}))
	app.RegisterService(application.NewServiceWithOptions(desktop.NewNotificationService(notifier), application.ServiceOptions{
		MarshalError: desktop.MarshalError,
	}))

	app.Event.On(desktop.EventFormSubmit, func(e *application.CustomEvent) {
		f, ok := e.Data.(desktop.FormSubmit)
		if !ok {
			slog.Warn("ignored form submit", "reason", "bad payload")
			return
		}
		if err := ctrl.Submit(f); err != nil {
			slog.Warn("ignored form submit", "session_id", f.SessionID, "surface_id", f.SurfaceID, "revision", f.Revision, "err", err)
		}
	})
	app.Event.On(desktop.EventFormCancel, func(e *application.CustomEvent) {
		f, ok := e.Data.(desktop.FormCancel)
		if !ok {
			slog.Warn("ignored form cancel", "reason", "bad payload")
			return
		}
		if err := ctrl.Cancel(f); err != nil {
			slog.Warn("ignored form cancel", "session_id", f.SessionID, "surface_id", f.SurfaceID, "revision", f.Revision, "err", err)
		}
	})

	app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:  "Metamong",
		Width:  1280,
		Height: 800,
		Mac: application.MacWindow{
			Backdrop: application.MacBackdropTranslucent,
			TitleBar: application.MacTitleBarHiddenInset,
		},
		BackgroundColour: application.NewRGB(11, 12, 15),
		URL:              windowURL(liveCanvasSend),
	})

	return app.Run()
}

func windowURL(liveCanvasSend bool) string {
	if liveCanvasSend {
		return "/?canvas-live-send=1"
	}
	return "/"
}

func openMods(liveDir, configDir string, configErr error, fetcher mod.Fetcher, target mod.Target, emit mod.Emitter) *mod.Manager {
	modsDir := ""
	switch {
	case liveDir != "":
		modsDir = filepath.Join(liveDir, "mods")
	case configErr == nil:
		modsDir = filepath.Join(configDir, "metamong", "mods")
	}
	mgr, err := mod.OpenManager(modsDir, fetcher, target, emit)
	if err != nil {
		slog.Warn("declarative mods disabled", "err", err)
		mgr, _ = mod.OpenManager("", fetcher, target, emit)
	}
	return mgr
}

func openSaved() (desktop.Saver, []sessionstore.Record) {
	path, err := sessionstore.DefaultPath()
	if err != nil {
		slog.Warn("sessions are not saved", "err", err)
		return nil, nil
	}
	d, err := sessionstore.Open(path)
	if err != nil {
		slog.Warn("sessions are not saved", "err", err)
		return nil, nil
	}
	records, err := d.Load()
	if err != nil {
		slog.Warn("skipped saved sessions", "err", err)
	}
	return d, records
}
