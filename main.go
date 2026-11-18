// Command metamong is a desktop canvas where an AI coding agent renders live UI and charts.
package main

import (
	"embed"
	"log"

	"github.com/wailsapp/wails/v3/pkg/application"

	"github.com/doodlincorp/metamong/internal/canvas"
	"github.com/doodlincorp/metamong/internal/surface"
)

//go:embed all:frontend/dist
var assets embed.FS

func main() {
	// Registering the payload type lets the binding generator emit a typed event API.
	application.RegisterEvent[surface.Surface](canvas.EventSurfaceChanged)

	store := surface.NewStore()

	app := application.New(application.Options{
		Name:        "Metamong",
		Description: "Live UI canvas for AI coding agents",
		Services: []application.Service{
			application.NewService(canvas.NewService(store)),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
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
