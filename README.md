<p align="center">
  <img src="build/appicon.png" alt="Metamong logo" width="96" height="96" />
</p>

<h1 align="center">Metamong</h1>

<p align="center"><strong>A live declarative UI &amp; chart canvas for AI agents on macOS.</strong></p>

[![Go](https://img.shields.io/badge/Go-1.26+-00ADD8?logo=go&logoColor=white)](https://go.dev)
[![Wails v3](https://img.shields.io/badge/Wails-v3-DF0000)](https://v3.wails.io)
[![Lit](https://img.shields.io/badge/Lit-Web_Components-324FFF?logo=lit&logoColor=white)](https://lit.dev)
[![macOS](https://img.shields.io/badge/macOS-12+-000000?logo=apple&logoColor=white)](https://apple.com)

Metamong wraps the [Pi](https://pi.dev) agent runtime (`pi --mode rpc`) inside a native macOS desktop app so AI models — including **xAI Grok**, Anthropic Claude, OpenAI, and Gemini — can render interactive **A2UI v1.0** interfaces, structured forms, **Vega-Lite** charts, and interactive **whiteboards** in real time alongside your conversation.

---

## Why Metamong?

AI agents are great at querying data and reasoning, but text-only chat and raw terminal output break down when you want to **inspect dashboards, compare charts, explore row details, or submit structured parameters**.

Metamong solves this without executing untrusted HTML/JS:

- **Declarative-only rendering** — Agents emit **A2UI v1.0** component trees, **Vega-Lite** chart specs, and **whiteboard** diagram payloads. Arbitrary scripts, inline HTML, and external URLs are blocked at both the Go validator and frontend renderer layers.
- **In-place live updates** — Reusing a `surface_id` updates an existing card in place instead of spamming chat history; new IDs add new cards to a 12-column dashboard grid.
- **Two-way structured input (`request_input`)** — Agents can pause a tool call on an interactive A2UI form card and receive validated JSON values when the user submits, cancels, or times out.
- **Multi-provider by default (xAI Grok ready)** — Powered by `pi --mode rpc`, you can run Metamong with **Grok (`XAI_API_KEY`)** or switch between providers, models, and reasoning levels mid-session without restarting.

---

## Key Features

- **Real-Time Streaming Chat** — LF-delimited JSONL RPC (`internal/pirpc`) with live `text_delta` / `thinking_delta` streaming, collapsible reasoning blocks, tool execution status & timing, mid-turn steering (`Steer`), and instant cancellation (`Stop`).
- **Zero-Config Embedded Tool Extension** — Ships an embedded Pi extension ([`metamong.mjs`](internal/pisession/ext/metamong.mjs)) loaded per session via `-e`, exposing `render_ui` and `request_input` over a per-session loopback HTTP API (`127.0.0.1:<random>`) protected by constant-time Bearer token auth.
- **12-Column Interactive Canvas** — Drag and resize cards, organize views into named tabs (`page`), open slide-over detail panels (`display: "panel"`) without an agent round-trip, undo deletions, and trigger registered read-only Canvas API calls or direct agent follow-up actions (`metamong_agent`).
- **Interactive Whiteboard Cards (`whiteboard`)** — Excalidraw-style SVG diagram cards (`select`, `pan`, shapes, arrows, freehand path, text, eraser, color palette, undo, zoom/fit, bottom height resizer, and fullscreen expansion) that agents can pre-populate via `render_ui` and users can sketch on directly.
- **In-Chat Tool Permission Cards** — Supports `auto`, `manual`, and `plan` (read-only) permission modes. In `manual` mode, mutating tools (`bash`, `edit`, `write`) are intercepted via Pi's `tool_call` hook and presented as native permission cards (`Allow once`, `Allow for session`, `Deny` with optional reason).
- **Multi-Session Workspace** — Run up to 8 isolated sessions concurrently, persist, search, and rename sessions with their canvases, attach files, reference workspace files via `@`, navigate per-session prompt history (`ArrowUp`/`ArrowDown`), use global keyboard shortcuts, switch between English and Korean localization, and run `/compact`, `/clear`, and `/fork`.

---

## Using Metamong with xAI Grok

Because Metamong runs on Pi's multi-provider RPC engine, you can run it directly with **xAI Grok** models:

```bash
# 1. Configure your xAI API key (or sign in via `pi auth login xai`)
export XAI_API_KEY="your-xai-api-key"

# 2. Launch Metamong
wails3 task dev
```

Once inside a session:
1. Click the model selector in the chat toolbar and choose a **Grok (`xai/...`)** model.
2. Ask Grok to build a live dashboard — for example:
   > *"Fetch the latest stats and use `render_ui` to draw a two-column Vega-Lite dashboard with a detail panel for each row, then ask me which item to inspect with `request_input`."*
3. Watch charts, tables, and interactive forms appear live on the canvas next to the chat.

---

## Architecture

```
┌──────────────────────── Metamong (Wails v3) ─────────────────────────┐
│  Frontend (Lit WebView)                Backend (Go)                  │
│  ┌──────────────┐ ┌──────────────┐     ┌──────────────────────────┐  │
│  │ Chat         │ │ Canvas       │◀───▶│ desktop.Controller       │  │
│  │ (streaming,  │ │ (A2UI v1.0 / │     │  ├─ SessionService       │  │
│  │  permissions)│ │  Vega-Lite / │     │  ├─ canvas.Service / API │  │
│  │              │ │  Whiteboard) │     │  └─ pisession.Session    │  │
│  └──────────────┘ └──────────────┘     │      ├─ pirpc.Client     │  │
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

### Security & Trust Boundaries

- **No code execution in the canvas** — Only declarative A2UI v1.0 (with media/external-URL components stripped), inline-data Vega-Lite specs, and URL-free whiteboard payloads are rendered.
- **Strict WebView binding boundary** — Bound Wails services (`SessionService`, `canvas.Service`, `canvas.API`, `NotificationService`) never accept arbitrary paths, CLI flags, or environment variables from the WebView.
- **Per-session loopback isolation** — Each session spawns its own `127.0.0.1` tool API with a 256-bit random Bearer token passed only via environment variables, never written to disk.

---

## Prerequisites & Quick Start

- **macOS** 12+
- **Go** 1.26+
- **Node.js** 22+ & **npm**
- **Wails v3 CLI** (`wails3`)
- **Pi CLI** (`@earendil-works/pi-coding-agent` v1.7.0+ in `PATH`)

```bash
# Development mode (hot reload)
wails3 task dev

# Production macOS binary
wails3 task build

# Package macOS .app bundle (ad-hoc signed)
wails3 task darwin:package

# Package Universal (arm64 + amd64) .app bundle
wails3 task darwin:package:universal

# Package styled .dmg installer
wails3 task darwin:package:dmg

# Sign & notarize with Developer ID (requires `wails3 setup`)
wails3 task darwin:sign:notarize
```

All agent sessions run in `~/.metamong` by default so your host filesystem stays isolated.

---

## Testing & Verification

Metamong enforces automated linting, race-tested Go packages, Lit component tests, and Playwright WebKit E2E tests:

| Command | Purpose |
| --- | --- |
| `wails3 task fmt` | Format Go (`gofumpt`, `goimports`) and frontend (`prettier`, `eslint --fix`) |
| `wails3 task lint` | Run `golangci-lint`, `tsc --noEmit`, `eslint`, and `prettier --check` |
| `wails3 task test` | Run `go test -race . ./internal/...` and Vitest component tests |
| `wails3 task test:e2e` | Run Playwright WebKit E2E tests against the fake Wails runtime |
| `wails3 task verify` | Full quality gate: `lint` + `test` + harness validation |

### Live Pi Integration Test

Verify end-to-end tool execution (`pi --mode rpc` → `metamong.mjs` → `render_ui` → `surface.Store`) against your local Pi installation:

```bash
METAMONG_LIVE_PI=1 go test -v -run TestLivePi ./internal/desktop
```

---

## Roadmap

- [ ] **Grok-first presets & workflows** — Dedicated xAI Grok model profiles, reasoning presets, and live dashboard prompt templates
- [x] **Declarative Mods** — Promote any canvas card into a reusable, auto-refreshing widget backed by user-registered Canvas API operations (`internal/mod`)
- [x] **Sandboxed Custom Mods** — Isolated `sandbox="allow-scripts"` iframe widgets (`connect-src 'none'`, SHA-256 hash-pinned code approval with line-by-line diff review)
- [x] **Interactive Whiteboard Cards** — Excalidraw-style vector diagrams and architecture sketches on the canvas
- [ ] **Signed & Notarized macOS DMG releases**

---

## Documentation

- Architecture & trust boundaries: [`docs/architecture.md`](docs/architecture.md)
- Feature map & verification paths: [`docs/feature-map.md`](docs/feature-map.md)
- Product spec: [`docs/spec.md`](docs/spec.md)
- Contributor & agent guidelines: [`AGENTS.md`](AGENTS.md)
