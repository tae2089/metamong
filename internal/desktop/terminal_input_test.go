package desktop

import (
	"reflect"
	"testing"
)

func TestPasteAndSubmitStopsWhenConfirmationOpensAfterPaste(t *testing.T) {
	var writes []string
	waiting := false
	err := pasteAndSubmit("draft", func(data string) error {
		writes = append(writes, data)
		waiting = true
		return nil
	}, func() bool { return waiting })
	if err == nil {
		t.Fatal("submission did not report the interruption")
	}
	if want := []string{"\x1b[200~draft\x1b[201~"}; !reflect.DeepEqual(writes, want) {
		t.Fatalf("PTY writes = %q, want only paste %q", writes, want)
	}
}
