package desktop

import (
	"errors"
	"fmt"

	"github.com/doodlincorp/metamong/internal/mcpapproval"
)

var (
	// ErrMCPApprovalRequired means a .mcp.json server has no decision, so no
	// session starts until the user decides (spec §4.2.2).
	ErrMCPApprovalRequired = errors.New("mcp server approval required")
	// ErrUnknownMCPServer means a decision named a server that is not in
	// .mcp.json.
	ErrUnknownMCPServer = errors.New("unknown mcp server")
)

// mcpDecisions returns the decisions for the .mcp.json servers. It is empty
// when the controller has no approvals store.
func (c *Controller) mcpDecisions() (mcpapproval.Split, error) {
	if c.approvals == nil {
		return mcpapproval.Split{}, nil
	}
	servers, err := mcpapproval.ProjectServers(c.dir)
	if err != nil {
		return mcpapproval.Split{}, err
	}
	return c.approvals.Split(servers)
}

// requireMCPDecisions returns ErrMCPApprovalRequired when a .mcp.json server
// has no decision.
func (c *Controller) requireMCPDecisions() error {
	split, err := c.mcpDecisions()
	if err != nil {
		return err
	}
	if len(split.Pending) > 0 {
		return ErrMCPApprovalRequired
	}
	return nil
}

// requireReady checks what a start needs before it runs Claude: a login, the
// folder trust, and a decision for every .mcp.json server.
func (c *Controller) requireReady() error {
	if err := c.requireLogin(); err != nil {
		return err
	}
	if err := c.requireTrust(); err != nil {
		return err
	}
	return c.requireMCPDecisions()
}

// PendingMCPServers returns the .mcp.json servers without a decision.
func (s *SessionService) PendingMCPServers() ([]string, error) {
	split, err := s.c.mcpDecisions()
	if err != nil {
		return nil, err
	}
	if split.Pending == nil {
		return []string{}, nil
	}
	return split.Pending, nil
}

// DecideMCPServer stores whether the .mcp.json server name may run in the
// sessions that start from now on, while its config stays as it is now.
func (s *SessionService) DecideMCPServer(name string, enabled bool) error {
	if s.c.approvals == nil {
		return fmt.Errorf("%w: %q", ErrUnknownMCPServer, name)
	}
	servers, err := mcpapproval.ProjectServers(s.c.dir)
	if err != nil {
		return err
	}
	fingerprint, ok := servers[name]
	if !ok {
		return fmt.Errorf("%w: %q", ErrUnknownMCPServer, name)
	}
	return s.c.approvals.Decide(name, fingerprint, enabled)
}
