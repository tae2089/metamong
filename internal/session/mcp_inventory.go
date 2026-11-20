package session

import (
	"context"
	"fmt"
	"os/exec"
	"regexp"
	"strings"
)

// MCPServerStatus is a configured MCP server and its last health check result.
type MCPServerStatus struct {
	Name  string `json:"name"`
	State string `json:"state"`
}

var mcpServerName = regexp.MustCompile(`^[\pL\pN][\pL\pN ._-]{0,79}$`)

// MCPInventory reads Claude's workspace configuration and health checks.
func (c ClaudeCode) MCPInventory(ctx context.Context, dir string) ([]MCPServerStatus, error) {
	name := c.Path
	if name == "" {
		name = "claude"
	}
	path, err := exec.LookPath(name)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrAgentNotFound, err)
	}
	output, err := claudeSubcommand(ctx, path, dir, "mcp", "list").Output()
	if err != nil {
		return nil, fmt.Errorf("read Claude MCP inventory: %w", err)
	}
	return parseMCPInventory(string(output)), nil
}

func parseMCPInventory(output string) []MCPServerStatus {
	var servers []MCPServerStatus
	for line := range strings.SplitSeq(output, "\n") {
		name, detail, found := strings.Cut(strings.TrimSpace(line), ": ")
		if !found || !mcpServerName.MatchString(name) {
			continue
		}
		var state string
		switch {
		case strings.HasSuffix(detail, " Connected"):
			state = "connected"
		case strings.HasSuffix(detail, " Failed to connect"):
			state = "failed"
		case strings.HasSuffix(detail, " Needs authentication"):
			state = "auth"
		case strings.HasSuffix(detail, " Pending approval"):
			state = "pending"
		case strings.HasSuffix(detail, " Disabled"):
			state = "disabled"
		default:
			continue
		}
		servers = append(servers, MCPServerStatus{Name: name, State: state})
	}
	return servers
}
