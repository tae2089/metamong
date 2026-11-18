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
	"github.com/doodlincorp/metamong/internal/mcpserver"
	"github.com/doodlincorp/metamong/internal/session"
	"github.com/doodlincorp/metamong/internal/surface"
)

//go:embed all:frontend/dist
var assets embed.FS

// shutdownTimeout bounds the session shutdown when the app quits. It covers
// the agent kill timeout plus server shutdown.
const shutdownTimeout = 15 * time.Second

func main() {
	// Registering the payload types lets the binding generator emit a typed
	// event API and makes Wails decode frontend events into these types.
	application.RegisterEvent[surface.Surface](canvas.EventSurfaceChanged)
	application.RegisterEvent[desktop.TerminalOutput](desktop.EventTerminalOutput)
	application.RegisterEvent[desktop.AgentStatus](desktop.EventAgentStatus)
	application.RegisterEvent[mcpserver.InputClosed](desktop.EventInputClosed)
	application.RegisterEvent[desktop.FormSubmit](desktop.EventFormSubmit)
	application.RegisterEvent[desktop.FormCancel](desktop.EventFormCancel)

	store := surface.NewStore()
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
		// Stop the session before Wails ends so no agent process is left
		// behind (spec §4.3).
		OnShutdown: func() {
			ctx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
			defer cancel()
			if err := ctrl.Close(ctx); err != nil {
				slog.Error("close agent session", "err", err)
			}
		},
	})

	ctrl = desktop.NewController(session.ClaudeCode{}, canvas.NewRenderer(store, app.Event), app.Event)
	// Only read-only canvas.Service and TerminalService are bound. Session
	// control and the Renderer stay in Go (docs/architecture.md §3).
	app.RegisterService(application.NewService(canvas.NewService(store)))
	app.RegisterService(application.NewService(ctrl.Terminal()))

	app.Event.On(desktop.EventFormSubmit, func(e *application.CustomEvent) {
		f, ok := e.Data.(desktop.FormSubmit)
		if !ok {
			slog.Warn("ignored form submit", "reason", "bad payload")
			return
		}
		if err := ctrl.Submit(f); err != nil {
			slog.Warn("ignored form submit", "surface_id", f.SurfaceID, "revision", f.Revision, "err", err)
		}
	})
	app.Event.On(desktop.EventFormCancel, func(e *application.CustomEvent) {
		f, ok := e.Data.(desktop.FormCancel)
		if !ok {
			slog.Warn("ignored form cancel", "reason", "bad payload")
			return
		}
		if err := ctrl.Cancel(f); err != nil {
			slog.Warn("ignored form cancel", "surface_id", f.SurfaceID, "revision", f.Revision, "err", err)
		}
	})

	// Wails runs application event listeners in their own goroutine, so the
	// blocking folder dialog does not hold up the event loop.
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

// startSession asks for the agent's working folder and starts the session
// (spec §4.2). Cancelling the dialog or a failed start quits the app.
func startSession(app *application.App, ctrl *desktop.Controller) {
	dir, err := app.Dialog.OpenFile().
		SetTitle("Choose the folder the agent works in").
		CanChooseDirectories(true).
		CanChooseFiles(false).
		CanCreateDirectories(true).
		PromptForSingleSelection()
	if err != nil {
		showErrorAndQuit(app, "Could not open the folder dialog", err)
		return
	}
	if dir == "" {
		app.Quit()
		return
	}
	switch err := ctrl.Start(dir); {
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
