package desktop

import (
	"strconv"
	"testing"
)

func TestBashChangeHistoryKeepsRecentCallsWhenFull(t *testing.T) {
	var history bashChangeHistory
	for i := range 257 {
		history.record(strconv.Itoa(i), []string{"report.txt"})
	}
	if len(history.paths) != 256 || history.paths["0"] != nil || len(history.paths["255"]) != 1 || len(history.paths["256"]) != 1 {
		t.Fatal("the history should evict only the oldest entry")
	}
}
