//go:build !livecheck

package main

// liveCheckEnv ignores the verify:live variables: only builds tagged livecheck
// read them, so a release binary never changes its work directory or enables
// canvas auto-submit from the environment.
func liveCheckEnv() (dir string, canvasSend bool) {
	return "", false
}
