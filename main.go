package main

import (
	"embed"
	"io/fs"
	"log"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	windowsOptions "github.com/wailsapp/wails/v2/pkg/options/windows"
)

//go:embed all:frontend
var assets embed.FS

func main() {
	app := NewApp()
	frontend, err := fs.Sub(assets, "frontend")
	if err != nil {
		log.Fatal(err)
	}
	err = wails.Run(&options.App{
		Title:            "ServLab SFClient",
		Width:            1440,
		Height:           900,
		MinWidth:         1080,
		MinHeight:        700,
		AssetServer:      &assetserver.Options{Assets: frontend},
		BackgroundColour: &options.RGBA{R: 12, G: 15, B: 20, A: 1},
		Windows: &windowsOptions.Options{
			Theme: windowsOptions.Dark,
			CustomTheme: &windowsOptions.ThemeSettings{
				DarkModeTitleBar: windowsOptions.RGB(10, 10, 10), DarkModeTitleBarInactive: windowsOptions.RGB(13, 13, 13),
				DarkModeTitleText: windowsOptions.RGB(255, 255, 255), DarkModeTitleTextInactive: windowsOptions.RGB(180, 180, 180),
				DarkModeBorder: windowsOptions.RGB(38, 38, 38), DarkModeBorderInactive: windowsOptions.RGB(38, 38, 38),
				LightModeTitleBar: windowsOptions.RGB(242, 244, 248), LightModeTitleBarInactive: windowsOptions.RGB(242, 244, 248),
				LightModeTitleText: windowsOptions.RGB(23, 26, 32), LightModeTitleTextInactive: windowsOptions.RGB(95, 102, 115),
				LightModeBorder: windowsOptions.RGB(220, 225, 233), LightModeBorderInactive: windowsOptions.RGB(220, 225, 233),
			},
		},
		OnStartup:  app.startup,
		OnShutdown: app.shutdown,
		Bind:       []interface{}{app},
	})
	if err != nil {
		log.Fatal(err)
	}
}
