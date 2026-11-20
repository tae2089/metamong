package transcript

import "testing"

func TestContextUsageRecordBecomesOneCard(t *testing.T) {
	var d decoder
	got := d.decode([]byte(`{"type":"user","isMeta":true,"uuid":"ctx-1","message":{"role":"user","content":"## Context Usage\n\n**Tokens:** 40.2k / 200k (20%)"}}`))
	if len(got) != 1 || got[0].Kind != "context" || got[0].Role != "system" || got[0].ID != "ctx-1:0" {
		t.Fatalf("decode = %+v, want one context card", got)
	}
	if got[0].Text != "## Context Usage\n\n**Tokens:** 40.2k / 200k (20%)" {
		t.Errorf("text = %q", got[0].Text)
	}
}

func TestOtherMetaRecordsStayHidden(t *testing.T) {
	var d decoder
	for _, line := range []string{
		`{"type":"user","isMeta":true,"uuid":"m-1","message":{"role":"user","content":"Caveat: local command output"}}`,
		`{"type":"user","isMeta":false,"uuid":"m-2","message":{"role":"user","content":"<local-command-stdout>## Context Usage</local-command-stdout>"}}`,
		`{"type":"assistant","isMeta":true,"uuid":"m-3","message":{"role":"assistant","content":"## Context Usage"}}`,
	} {
		if got := d.decode([]byte(line)); len(got) != 0 {
			t.Errorf("decode(%s) = %+v, want nothing", line, got)
		}
	}
}
