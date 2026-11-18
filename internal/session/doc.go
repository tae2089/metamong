// Package session owns one agent session: the MCP server, the temporary MCP
// config file, the agent process, and its PTY.
//
// Invariants:
//   - The agent always runs interactive inside the PTY. Headless modes such as
//     -p or --print are never used (spec D15).
//   - The MCP token reaches the agent only through the TokenEnv environment
//     variable. It never appears in args, files, logs, or errors.
//   - Close stops everything in the order of spec §4.3 and leaves no process,
//     goroutine, or config file behind.
package session
