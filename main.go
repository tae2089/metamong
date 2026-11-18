// Command metamong is a desktop canvas where an AI coding agent renders live UI and charts.
package main

import (
	"context"
	"embed"
	"errors"
	"log"
	"log/slog"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"github.com/doodlincorp/metamong/internal/canvas"
	"github.com/doodlincorp/metamong/internal/desktop"
	"github.com/doodlincorp/metamong/internal/session"
	"github.com/doodlincorp/metamong/internal/workdir"
)

//go:embed all:frontend/dist
var assets embed.FS

// shutdownTimeout bounds the session shutdown when the app quits. Sessions
// close in parallel, so it covers one agent kill timeout plus server
// shutdown.
const shutdownTimeout = 15 * time.Second

func main() {
	// Registering the payload types lets the binding generator emit a typed
	// event API and makes Wails decode frontend events into these types.
	application.RegisterEvent[canvas.SurfaceChanged](canvas.EventSurfaceChanged)
	application.RegisterEvent[desktop.TerminalOutput](desktop.EventTerminalOutput)
	application.RegisterEvent[desktop.AgentStatus](desktop.EventAgentStatus)
	application.RegisterEvent[desktop.InputClosed](desktop.EventInputClosed)
	application.RegisterEvent[desktop.ChatMessages](desktop.EventChatMessages)
	application.RegisterEvent[desktop.SessionInfo](desktop.EventSessionChanged)
	application.RegisterEvent[desktop.FormSubmit](desktop.EventFormSubmit)
	application.RegisterEvent[desktop.FormCancel](desktop.EventFormCancel)

	dir, err := workdir.Default()
	if err != nil {
		log.Fatal(err)
	}
	var ctrl *desktop.Controller

	app := application.New(application.Options{
		Name:        "Metamong",
		Description: "Live UI canvas for AI coding agents",
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
		// Stop every session before Wails ends so no agent process is left
		// behind (spec §4.3, §4.7).
		OnShutdown: func() {
			ctx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
			defer cancel()
			if err := ctrl.Close(ctx); err != nil {
				slog.Error("close agent sessions", "err", err)
			}
		},
	})

	ctrl = desktop.NewController(desktop.Config{Launcher: session.ClaudeCode{}, Emitter: app.Event, Dir: dir})
	// The bound services take no path, argument, or environment variable from
	// the WebView. The Renderer and form results stay in Go
	// (docs/architecture.md §3).
	app.RegisterService(application.NewService(canvas.NewService(ctrl)))
	app.RegisterService(application.NewService(ctrl.Terminal()))
	app.RegisterService(application.NewService(ctrl.Sessions()))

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

	// Until the frontend has session tabs, the app opens one session at
	// start (interim behavior, spec §4.2). Wails runs application event listeners in their own goroutine,
	// so the start does not hold up the event loop.
	app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
		startSession(app, ctrl)
	})

	app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:  "Metamong",
		Width:  1280,
		Height: 800,
		Mac: application.MacWindow{
			InvisibleTitleBarHeight: 50,
			Backdrop:                application.MacBackdropTranslucent,
			TitleBar:                application.MacTitleBarHiddenInset,
		},
		BackgroundColour: application.NewRGB(6, 7, 15),
		URL:              "/",
	})

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}

// startSession opens the first session. A failed start quits the app.
func startSession(app *application.App, ctrl *desktop.Controller) {
	switch _, err := ctrl.Sessions().New(); {
	case errors.Is(err, desktop.ErrClosed):
		// The app is already quitting.
	case err != nil:
		showErrorAndQuit(app, "Could not start the agent", err)
	}
}

func showErrorAndQuit(app *application.App, title string, err error) {
	slog.Error(title, "err", err)
	app.Dialog.Error().SetTitle(title).SetMessage(err.Error()).Show()
	app.Quit()
}
