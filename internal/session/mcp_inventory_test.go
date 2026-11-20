package session

import (
	"slices"
	"testing"
)

func TestParseMCPInventoryKeepsOnlyServerNamesAndStates(t *testing.T) {
	output := "Checking MCP server health...\n" +
		"local: npx example --header test-only-credential - ✓ Connected\n" +
		"claude.ai Example: https://example.invalid/mcp - ! Needs authentication\n" +
		"waiting: https://example.invalid/mcp - ⏸ Pending approval\n" +
		"missing: https://example.invalid/mcp - ✗ Failed to connect\n" +
		"https://example.invalid: unexpected - ✓ Connected\n"
	want := []MCPServerStatus{
		{Name: "local", State: "connected"},
		{Name: "claude.ai Example", State: "auth"},
		{Name: "waiting", State: "pending"},
		{Name: "missing", State: "failed"},
	}
	if got := parseMCPInventory(output); !slices.Equal(got, want) {
		t.Fatalf("inventory = %v, want %v", got, want)
	}
}
