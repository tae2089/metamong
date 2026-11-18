# Metamong

A macOS desktop canvas where an AI coding agent (Claude Code) draws A2UI screens
and Vega-Lite charts in real time through MCP tools. Built with Go, Wails v3, and Lit.

- Product spec: [`docs/spec.md`](docs/spec.md)
- Rules for contributors and agents: [`AGENTS.md`](AGENTS.md)

## Commands

`task` is not required; use `wails3 task`.

| Command | Purpose |
| --- | --- |
| `wails3 task dev` | Run in development mode |
| `wails3 task verify` | Lint, tests, and harness checks |
| `wails3 task test:e2e` | Playwright E2E with a fake Wails runtime |
