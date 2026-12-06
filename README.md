# Metamong

A macOS desktop app where a [Pi](https://pi.dev) AI agent chats with you and renders live **A2UI v1.0** interfaces and **Vega-Lite** charts on a side-by-side canvas. Built with **Go**, **Wails v3**, and **Lit**.

## Features

- **Pi RPC Runtime (`pi --mode rpc`)** — Communicates with Pi over LF-delimited JSONL on stdin/stdout with real-time token streaming, thinking blocks, tool execution status, mid-turn steering (`Steer`), and cancellation (`Stop`).
- **Embedded Canvas Extension** — Bundles a zero-dependency Pi extension ([`metamong.mjs`](internal/pisession/ext/metamong.mjs)) that registers `render_ui` and `request_input` directly against a per-session loopback HTTP API (`127.0.0.1`, constant-time Bearer token auth).
- **Live A2UI & Vega-Lite Canvas** — Declarative, code-execution-free rendering with strict validation (external data URLs in Vega-Lite and unsafe media/URL components in A2UI are blocked).
- **12-Column Dashboard Grid** — Drag and resize cards, organize tabs (`page`), open slide-over detail panels (`display: "panel"`), undo deletions, and trigger registered read-only Canvas API actions or direct Agent follow-up requests.
- **Structured Forms (`request_input`)** — Render A2UI forms on the canvas and wait for user submission, cancellation, or timeout; resolved values return directly to the agent tool call.
- **Multi-Provider Models & Permissions** — Switch providers/models (`AvailableModels`), thinking levels (`off`–`max`), and permission modes (`auto`, `manual`, `plan`) from the chat composer. In `manual` mode, mutating tools (`bash`, `edit`, `write`) prompt via in-chat permission cards.
- **Multi-Session Workspace** — Run up to 8 isolated sessions, persist and reopen sessions with their canvases, attach files, mention workspace files with `@`, and use `/compact`, `/clear`, and `/fork`.

## Architecture

```
┌──────────────────────── Metamong (Wails v3) ─────────────────────────┐
│  Frontend (Lit WebView)                Backend (Go)                  │
│  ┌──────────────┐ ┌──────────────┐     ┌──────────────────────────┐  │
│  │ Chat         │ │ Canvas       │◀───▶│ desktop.Controller       │  │
│  │ (streaming,  │ │ (A2UI v1.0 / │     │  ├─ SessionService       │  │
│  │  permissions)│ │  Vega-Lite)  │     │  ├─ canvas.Service / API │  │
│  └──────────────┘ └──────────────┘     │  └─ pisession.Session    │  │
│                                        │      ├─ pirpc.Client     │  │
│                                        │      ├─ surface.Store    │  │
│                                        │      └─ toolapi (HTTP)   │  │
└────────────────────────────────────────┴──────┬──────────▲────────┴──┘
                              stdin/stdout JSONL│          │ HTTP POST
                            (commands / events  │          │ 127.0.0.1:<port>
                             / extension_ui)    ▼          │ Bearer $TOKEN
                                       ┌───────────────────┴────────┐
                                       │ pi --mode rpc -e ext.mjs   │
                                       │  └─ metamong extension     │
                                       │     - render_ui            │
                                       │     - request_input        │
                                       │     - tool_call permission │
                                       └────────────────────────────┘
```

## Prerequisites

- **macOS** 12+
- **Go** 1.26+
- **Node.js** 22+ & **npm**
- **Wails v3 CLI** (`wails3`)
- **Pi CLI** (`@earendil-works/pi-coding-agent` v1.7.0+, `pi` available in `PATH` with provider credentials configured via `pi auth login` or environment variables)

## Quick Start

```bash
# Run in development mode
wails3 task dev

# Build a macOS production app bundle
wails3 task build
```

All sessions run in `~/.metamong` by default so your workspace stays isolated.

## Development Commands

Use `wails3 task` as the entrypoint:

| Command | Purpose |
| --- | --- |
| `wails3 task dev` | Launch Metamong in development mode |
| `wails3 task fmt` | Format Go (`gofumpt`, `goimports`) and frontend (`prettier`, `eslint --fix`) |
| `wails3 task lint` | Run `golangci-lint`, `tsc --noEmit`, `eslint`, and `prettier --check` |
| `wails3 task test` | Run Go tests (`go test -race . ./internal/...`) and Vitest component tests |
| `wails3 task test:e2e` | Run Playwright WebKit E2E tests against the fake Wails runtime |
| `wails3 task verify` | Run `lint`, `test`, and harness validation |

### Live Pi Integration Test

To run an end-to-end test against your local `pi` CLI and verify live `render_ui` execution:

```bash
METAMONG_LIVE_PI=1 go test -v -run TestLivePi ./internal/desktop
```

## Documentation

- Architecture & trust boundaries: [`docs/architecture.md`](docs/architecture.md)
- Feature map & verification paths: [`docs/feature-map.md`](docs/feature-map.md)
- Product spec: [`docs/spec.md`](docs/spec.md)
- Contributor & agent guidelines: [`AGENTS.md`](AGENTS.md)
