package transcript

import "testing"

func TestDecodeAssistantUsageIncludesCachedInput(t *testing.T) {
	const line = `{"type":"assistant","uuid":"a1","message":{"content":[{"type":"text","text":"hello"}],"usage":{"input_tokens":10,"cache_creation_input_tokens":20,"cache_read_input_tokens":60,"output_tokens":4}}}`
	var d decoder
	messages := d.decode([]byte(line))
	if len(messages) != 1 {
		t.Fatalf("decoded %d messages, want one", len(messages))
	}
	if got := messages[0].ContextInputTokens; got != 90 {
		t.Fatalf("input tokens = %d, want 90", got)
	}
}
