package transcript

import "testing"

func TestWritePreviewUsesRecordedOriginalFile(t *testing.T) {
	const request = `{"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"w1","name":"Write","input":{"file_path":"/workspace/orders.txt","content":"shipped"}}]}}`
	const result = `{"type":"user","uuid":"u1","toolUseResult":{"type":"update","filePath":"/workspace/orders.txt","content":"shipped","originalFile":"pending"},"message":{"content":[{"type":"tool_result","tool_use_id":"w1","content":"success"}]}}`
	var d decoder
	d.decode([]byte(request))
	got := d.decode([]byte(result))
	if len(got) != 1 || got[0].Edit == nil || got[0].Edit.Before != "pending" || got[0].Edit.After != "shipped" {
		t.Fatal("write did not expose the recorded before/after")
	}
}

func TestEditPreviewRequiresSuccessfulResult(t *testing.T) {
	const request = `{"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"e1","name":"Edit","input":{"file_path":"/workspace/orders.txt","old_string":"pending","new_string":"shipped"}}]}}`
	const result = `{"type":"user","uuid":"u1","message":{"content":[{"type":"tool_result","tool_use_id":"e1","content":"success"}]}}`
	var d decoder
	if got := d.decode([]byte(request)); len(got) != 1 || got[0].Edit != nil {
		t.Fatal("preview appeared before a result")
	}
	got := d.decode([]byte(result))
	if len(got) != 1 || got[0].Edit == nil || got[0].Edit.Before != "pending" || got[0].Edit.After != "shipped" {
		t.Fatal("successful edit did not expose its preview")
	}
	d.decode([]byte(request))
	const failure = `{"type":"user","uuid":"u2","message":{"content":[{"type":"tool_result","tool_use_id":"e1","is_error":true,"content":"failed"}]}}`
	if got := d.decode([]byte(failure)); len(got) != 1 || !got[0].IsError || got[0].Edit != nil {
		t.Fatal("failed edit exposed a preview")
	}
}
