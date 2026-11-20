package transcript

import "testing"

func TestCompactBoundaryBecomesOneNotice(t *testing.T) {
	var d decoder
	got := d.decode([]byte(`{"type":"system","subtype":"compact_boundary","uuid":"compact-1"}`))
	if len(got) != 1 || got[0].Kind != "compact" || got[0].ID != "compact-1:0" {
		t.Fatal("did not decode the confirmed compact boundary")
	}
}
