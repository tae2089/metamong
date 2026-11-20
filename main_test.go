package main

import "testing"

func TestReleaseBuildIgnoresLiveCheckEnv(t *testing.T) {
	t.Setenv("METAMONG_LIVE_CHECK_DIR", t.TempDir())
	t.Setenv("METAMONG_LIVE_CANVAS_SEND", "1")

	dir, canvasSend := liveCheckEnv()
	if dir != "" || canvasSend {
		t.Fatalf("liveCheckEnv() = %q, %v; want empty without the livecheck build tag", dir, canvasSend)
	}
}
