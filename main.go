package main

import (
	"embed"
	"os"

	"talus/internal/server"
)

//go:embed ui
var embeddedUI embed.FS

func main() {
	os.Exit(server.Main(embeddedUI, os.Args[1:]))
}
