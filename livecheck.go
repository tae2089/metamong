//go:build livecheck

package main

import "os"

// liveCheckEnv returns the verify:live work directory and whether the canvas
// may auto-submit through the PTY. Only builds tagged livecheck read them.
func liveCheckEnv() (dir string, canvasSend bool) {
	dir = os.Getenv("METAMONG_LIVE_CHECK_DIR")
	return dir, dir != "" && os.Getenv("METAMONG_LIVE_CANVAS_SEND") == "1"
}
