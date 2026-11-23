// Command metamong is a desktop canvas where an AI coding agent renders live UI and charts.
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

	"github.com/doodlincorp/metamong/internal/canvas"
	"github.com/doodlincorp/metamong/internal/claudetrust"
	"github.com/doodlincorp/metamong/internal/desktop"
	"github.com/doodlincorp/metamong/internal/mcpapproval"
	"github.com/doodlincorp/metamong/internal/session"
	"github.com/doodlincorp/metamong/internal/sessionstore"
	"github.com/doodlincorp/metamong/internal/workdir"
)

//go:embed all:frontend/dist
var assets embed.FS

// shutdownTimeout bounds the session shutdown when the app quits. Sessions
// close in parallel, so it covers one agent kill timeout plus server
// shutdown.
const shutdownTimeout = 15 * time.Second

func main() {
	if len(os.Args) == 3 && os.Args[1] == "--metamong-statusline" {
		if err := session.ForwardStatusline(context.Background(), os.Args[2], os.Stdin); err != nil {
			os.Exit(1)
		}
		return
	}
	if err := runApp(); err != nil {
		log.Fatal(err)
	}
}

// openAttachments opens this run's attachment folder in the agent's working
// directory dir and returns it and a func that removes it. Without a folder
// the app still runs; attaching files then fails with
// attachments_unavailable (spec §4.6).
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
	// Registering the payload types lets the binding generator emit a typed
	// event API and makes Wails decode frontend events into these types.
	application.RegisterEvent[canvas.SurfaceChanged](canvas.EventSurfaceChanged)
	application.RegisterEvent[desktop.TerminalOutput](desktop.EventTerminalOutput)
	application.RegisterEvent[desktop.AgentStatus](desktop.EventAgentStatus)
	application.RegisterEvent[desktop.InputClosed](desktop.EventInputClosed)
	application.RegisterEvent[desktop.ChatMessages](desktop.EventChatMessages)
	application.RegisterEvent[string](desktop.EventPermissionsChanged)
	application.RegisterEvent[desktop.LoginChanged](desktop.EventLoginChanged)
	application.RegisterEvent[desktop.SessionInfo](desktop.EventSessionChanged)
	application.RegisterEvent[desktop.FormSubmit](desktop.EventFormSubmit)
	application.RegisterEvent[desktop.FormCancel](desktop.EventFormCancel)
	application.RegisterEvent[desktop.FormRejected](desktop.EventFormRejected)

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
	attachments, closeAttachments := openAttachments(dir)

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
			closeAttachments()
		},
	})

	var saved desktop.Saver
	var records []sessionstore.Record
	if liveDir == "" {
		saved, records = openSaved()
	}
	ctrl = desktop.NewController(desktop.Config{
		Launcher: session.ClaudeCode{}, Emitter: app.Event, Dir: dir, Saver: saved,
		MCPApprovals:     openMCPApprovals(liveDir),
		ClaudeConfigFile: claudeTrustFile(liveDir),
		Attachments:      attachments,
	})
	if err := ctrl.Restore(records); err != nil {
		slog.Warn("restore saved sessions", "err", err)
	}
	// The bound services take no path, argument, or environment variable from
	// the WebView. The Renderer and form results stay in Go
	// (docs/architecture.md §3).
	app.RegisterService(application.NewServiceWithOptions(canvas.NewService(ctrl), application.ServiceOptions{
		MarshalError: desktop.MarshalError,
	}))
	configDir, err := os.UserConfigDir()
	apiPath := ""
	switch {
	case liveDir != "":
		apiPath = filepath.Join(liveDir, "canvas-api.json")
	case err == nil:
		apiPath = filepath.Join(configDir, "metamong", "canvas-api.json")
	default:
		slog.Warn("canvas API user config directory unavailable")
	}
	api, err := canvas.LoadAPI(ctrl, apiPath)
	if err != nil {
		slog.Warn("canvas API disabled", "err", err)
	}
	app.RegisterService(application.NewServiceWithOptions(api, application.ServiceOptions{
		MarshalError: desktop.MarshalError,
	}))
	app.RegisterService(application.NewServiceWithOptions(ctrl.Terminal(), application.ServiceOptions{
		MarshalError: desktop.MarshalError,
	}))
	app.RegisterService(application.NewServiceWithOptions(ctrl.Sessions(), application.ServiceOptions{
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

// openSaved opens the saved session directory and reads its sessions (spec
// §4.8). When the directory cannot be found or is unsafe it logs a warning
// and returns a nil Saver, so the app runs without saving. When some files
// cannot be read it logs a warning and keeps saving.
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

// openMCPApprovals returns the store of .mcp.json server decisions in the
// user config directory, outside the agent's working directory (spec
// §4.2.2). A live check keeps them in its own directory. Nil, when the
// directory is unknown, leaves the approval to Claude's terminal.
func openMCPApprovals(liveDir string) *mcpapproval.Store {
	if liveDir != "" {
		return mcpapproval.Open(filepath.Join(liveDir, "mcp-approvals.json"))
	}
	configDir, err := os.UserConfigDir()
	if err != nil {
		slog.Warn("MCP approvals unavailable", "err", err)
		return nil
	}
	return mcpapproval.Open(filepath.Join(configDir, "metamong", "mcp-approvals.json"))
}

// claudeTrustFile returns Claude's config file, where the app reads and
// records the work folder trust (spec §4.2.3). Empty, for a live check or
// when the file is unknown, leaves the trust to Claude's terminal.
func claudeTrustFile(liveDir string) string {
	if liveDir != "" {
		return ""
	}
	file, err := claudetrust.ConfigFile()
	if err != nil {
		slog.Warn("Claude folder trust unavailable", "err", err)
		return ""
	}
	return file
}
