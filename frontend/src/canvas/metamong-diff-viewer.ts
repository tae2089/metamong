import { msg } from "@lit/localize";
import { LitElement, css, html, type PropertyValues, type TemplateResult } from "lit";
import { HeightResizerController, heightResizerStyles } from "../components/height-resizer";

export interface DiffOp {
  kind: "ctx" | "add" | "del";
  text: string;
  oldLine?: number;
  newLine?: number;
}

type ViewerPayload =
  | {
      kind: "diff";
      before: string;
      after: string;
      beforeLabel: string;
      afterLabel: string;
      mode: "unified" | "split";
    }
  | { kind: "json"; json: unknown; label: string }
  | { kind: "invalid" };

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/** Computes a line-by-line LCS diff for before/after text. */
export function computeLineDiff(before: string, after: string): DiffOp[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const m = a.length;
  const n = b.length;

  // Guard against huge quadratic DP tables on very large inputs.
  if (m * n > 250_000) {
    const out: DiffOp[] = [];
    a.forEach((line, i) => out.push({ kind: "del", text: line, oldLine: i + 1 }));
    b.forEach((line, i) => out.push({ kind: "add", text: line, newLine: i + 1 }));
    return out;
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      ops.push({ kind: "ctx", text: a[i], oldLine: i + 1, newLine: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ kind: "del", text: a[i], oldLine: i + 1 });
      i++;
    } else {
      ops.push({ kind: "add", text: b[j], newLine: j + 1 });
      j++;
    }
  }
  while (i < m) {
    ops.push({ kind: "del", text: a[i], oldLine: i + 1 });
    i++;
  }
  while (j < n) {
    ops.push({ kind: "add", text: b[j], newLine: j + 1 });
    j++;
  }
  return ops;
}

function normalizeViewerPayload(raw: unknown): ViewerPayload {
  if (!isRecord(raw)) return { kind: "invalid" };
  if (typeof raw.before === "string" && typeof raw.after === "string") {
    return {
      kind: "diff",
      before: raw.before,
      after: raw.after,
      beforeLabel:
        typeof raw.beforeLabel === "string" && raw.beforeLabel ? raw.beforeLabel : "Before",
      afterLabel: typeof raw.afterLabel === "string" && raw.afterLabel ? raw.afterLabel : "After",
      mode: raw.mode === "split" ? "split" : "unified",
    };
  }
  if ("json" in raw) {
    return {
      kind: "json",
      json: raw.json,
      label: typeof raw.label === "string" ? raw.label : "JSON",
    };
  }
  return { kind: "invalid" };
}

function jsonMatches(key: string, val: unknown, query: string): boolean {
  if (!query) return true;
  if (key.toLowerCase().includes(query)) return true;
  if (val === null || val === undefined) return String(val).includes(query);
  if (typeof val !== "object") return String(val).toLowerCase().includes(query);
  if (Array.isArray(val)) return val.some((item, idx) => jsonMatches(String(idx), item, query));
  return Object.entries(val as Record<string, unknown>).some(([k, v]) => jsonMatches(k, v, query));
}

/** Diff (unified/split) and collapsible JSON tree viewer for kind "diff" cards. */
export class MetamongDiffViewer extends LitElement {
  static override properties = {
    payload: { attribute: false },
    diffMode: { state: true },
    searchQuery: { state: true },
    collapsedPaths: { state: true },
    copiedPath: { state: true },
    expanded: { state: true },
  };

  declare payload: unknown;
  declare private diffMode: "unified" | "split";
  declare private searchQuery: string;
  declare private collapsedPaths: Set<string>;
  declare private copiedPath: string;
  declare private expanded: boolean;

  private parsed: ViewerPayload = { kind: "invalid" };
  private diffOps: DiffOp[] = [];
  private copyTimer: number | undefined;
  private resizer = new HeightResizerController(this, {
    measure: () => this.shadowRoot?.querySelector(".dv-body")?.clientHeight ?? 360,
  });

  constructor() {
    super();
    this.diffMode = "unified";
    this.searchQuery = "";
    this.collapsedPaths = new Set();
    this.copiedPath = "";
    this.expanded = false;
  }

  static override styles = [
    heightResizerStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        border: 1px solid var(--mm-border, #2a303b);
        border-radius: 8px;
        background: var(--mm-bg, #0d1016);
        overflow: hidden;
        font-size: 12px;
      }
      :host(.expanded) {
        position: fixed;
        inset: 16px;
        z-index: 9999;
        border-radius: 12px;
        box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
      }
      .dv-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        background: var(--mm-panel, #131720);
        border-bottom: 1px solid var(--mm-border, #2a303b);
      }
      .dv-label {
        font-weight: 600;
        color: var(--mm-text, #e8eaed);
      }
      .dv-stats {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11px;
        color: var(--mm-muted, #9aa0a6);
      }
      .dv-add-stat {
        color: #34d399;
      }
      .dv-del-stat {
        color: #f87171;
      }
      .dv-spacer {
        flex: 1 1 auto;
      }
      .dv-search {
        padding: 4px 8px;
        border-radius: 6px;
        border: 1px solid var(--mm-border, #2a303b);
        background: var(--mm-bg, #0d1016);
        color: var(--mm-text, #e8eaed);
        font-size: 12px;
      }
      .dv-btn {
        padding: 4px 8px;
        border-radius: 6px;
        border: 1px solid var(--mm-border, #2a303b);
        background: transparent;
        color: var(--mm-text, #e8eaed);
        font-size: 11px;
        cursor: pointer;
      }
      .dv-btn.active {
        background: rgba(96, 165, 250, 0.2);
        border-color: var(--mm-accent, #60a5fa);
      }
      .dv-btn:hover {
        background: rgba(255, 255, 255, 0.08);
      }
      .dv-body {
        overflow: auto;
        max-height: 420px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11.5px;
        line-height: 1.45;
      }
      :host(.expanded) .dv-body {
        max-height: none;
        flex: 1 1 auto;
      }
      .dv-line {
        display: grid;
        grid-template-columns: 38px 38px 18px 1fr;
        padding: 1px 8px;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .dv-row-add {
        background: rgba(52, 211, 153, 0.12);
        color: #a7f3d0;
      }
      .dv-row-del {
        background: rgba(248, 113, 113, 0.12);
        color: #fecaca;
      }
      .dv-ln {
        color: var(--mm-muted, #6b7280);
        user-select: none;
        text-align: right;
        padding-right: 8px;
      }
      .dv-sign {
        user-select: none;
        text-align: center;
      }
      .dv-split {
        display: grid;
        grid-template-columns: 1fr 1fr;
      }
      .dv-split-col {
        min-width: 0;
        border-right: 1px solid var(--mm-border, #2a303b);
      }
      .dv-split-col:last-child {
        border-right: 0;
      }
      .dv-split-head {
        padding: 4px 8px;
        background: var(--mm-panel, #131720);
        border-bottom: 1px solid var(--mm-border, #2a303b);
        color: var(--mm-muted, #9aa0a6);
        font-size: 11px;
      }
      .dv-split-line {
        display: grid;
        grid-template-columns: 34px 1fr;
        padding: 1px 8px;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .dv-tree {
        padding: 8px 10px;
      }
      .dv-node {
        padding-left: 14px;
      }
      .dv-node-row {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 2px 4px;
        border-radius: 4px;
      }
      .dv-node-row:hover {
        background: rgba(255, 255, 255, 0.04);
      }
      .dv-toggle {
        padding: 0 4px;
        border: 0;
        background: transparent;
        color: var(--mm-muted, #9aa0a6);
        cursor: pointer;
        font-family: inherit;
      }
      .dv-key {
        color: #93c5fd;
      }
      .dv-val-str {
        color: #86efac;
      }
      .dv-val-num {
        color: #fcd34d;
      }
      .dv-val-bool {
        color: #c4b5fd;
      }
      .dv-copy-path {
        opacity: 0;
        margin-left: auto;
        padding: 1px 6px;
        border-radius: 4px;
        border: 1px solid var(--mm-border, #2a303b);
        background: transparent;
        color: var(--mm-muted, #9aa0a6);
        font-size: 10px;
        cursor: pointer;
      }
      .dv-node-row:hover .dv-copy-path,
      .dv-copy-path:focus {
        opacity: 1;
      }
      .dv-empty {
        margin: 0;
        padding: 20px 12px;
        text-align: center;
        color: var(--mm-muted, #9aa0a6);
      }
    `,
  ];

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.expanded) {
      this.expanded = false;
    }
  };

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("keydown", this.onKeyDown);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.onKeyDown);
    if (this.copyTimer !== undefined) {
      window.clearTimeout(this.copyTimer);
    }
  }

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("payload")) {
      this.parsed = normalizeViewerPayload(this.payload);
      this.collapsedPaths = new Set();
      if (this.parsed.kind === "diff") {
        this.diffMode = this.parsed.mode;
        this.diffOps = computeLineDiff(this.parsed.before, this.parsed.after);
      } else {
        this.diffOps = [];
      }
    }
    if (changed.has("expanded")) {
      this.classList.toggle("expanded", this.expanded);
    }
  }

  private togglePath(path: string): void {
    const next = new Set(this.collapsedPaths);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    this.collapsedPaths = next;
  }

  private async copyJsonPath(path: string): Promise<void> {
    try {
      await navigator.clipboard?.writeText(path);
      this.copiedPath = path;
      if (this.copyTimer !== undefined) window.clearTimeout(this.copyTimer);
      this.copyTimer = window.setTimeout(() => {
        this.copiedPath = "";
      }, 1500);
    } catch {
      // Clipboard unavailable.
    }
  }

  private renderJsonNode(key: string, value: unknown, path: string): TemplateResult {
    const query = this.searchQuery.trim().toLowerCase();
    if (query && !jsonMatches(key, value, query)) {
      return html``;
    }

    const isObj = value !== null && typeof value === "object";
    const isArr = Array.isArray(value);
    const collapsed = this.collapsedPaths.has(path);

    if (!isObj) {
      const cls =
        typeof value === "string"
          ? "dv-val-str"
          : typeof value === "number"
            ? "dv-val-num"
            : "dv-val-bool";
      const display = typeof value === "string" ? `"${value}"` : String(value);
      return html`
        <div class="dv-node">
          <div class="dv-node-row">
            <span class="dv-key">${key}:</span>
            <span class=${cls}>${display}</span>
            <button
              type="button"
              class="dv-copy-path"
              data-path=${path}
              @click=${() => this.copyJsonPath(path)}
            >
              ${this.copiedPath === path ? msg("Copied") : msg("Copy path")}
            </button>
          </div>
        </div>
      `;
    }

    const entries = isArr
      ? (value as unknown[]).map((v, i): [string, unknown, string] => [
          String(i),
          v,
          `${path}[${i}]`,
        ])
      : Object.entries(value as Record<string, unknown>).map(
          ([k, v]): [string, unknown, string] => [k, v, `${path}.${k}`],
        );
    const summary = isArr ? `[${entries.length}]` : `{${entries.length}}`;

    return html`
      <div class="dv-node">
        <div class="dv-node-row">
          <button type="button" class="dv-toggle" @click=${() => this.togglePath(path)}>
            ${collapsed ? "▸" : "▾"}
          </button>
          <span class="dv-key">${key}</span>
          <span class="dv-stats">${summary}</span>
          <button
            type="button"
            class="dv-copy-path"
            data-path=${path}
            @click=${() => this.copyJsonPath(path)}
          >
            ${this.copiedPath === path ? msg("Copied") : msg("Copy path")}
          </button>
        </div>
        ${collapsed ? null : entries.map(([k, v, p]) => this.renderJsonNode(k, v, p))}
      </div>
    `;
  }

  override render() {
    if (this.parsed.kind === "invalid") {
      return html`<p class="dv-empty">${msg("Invalid diff or JSON payload.")}</p>`;
    }

    if (this.parsed.kind === "json") {
      return html`
        <div class="dv-toolbar">
          <span class="dv-label">${this.parsed.label}</span>
          <input
            class="dv-search"
            type="search"
            .value=${this.searchQuery}
            placeholder=${msg("Filter keys or values…")}
            aria-label=${msg("Filter keys or values")}
            @input=${(e: Event) => {
              this.searchQuery = (e.target as HTMLInputElement).value;
            }}
          />
          <span class="dv-spacer"></span>
          <button
            type="button"
            class="dv-btn"
            data-action="expand"
            @click=${() => {
              this.expanded = !this.expanded;
            }}
          >
            ${this.expanded ? msg("Collapse") : msg("Expand")}
          </button>
        </div>
        <div class="dv-body" style=${this.resizer.bodyStyle(this.expanded)}>
          <div class="dv-tree">${this.renderJsonNode("$", this.parsed.json, "$")}</div>
        </div>
        ${this.resizer.render(this.expanded)}
      `;
    }

    const adds = this.diffOps.filter((o) => o.kind === "add").length;
    const dels = this.diffOps.filter((o) => o.kind === "del").length;
    const { beforeLabel, afterLabel } = this.parsed;

    return html`
      <div class="dv-toolbar">
        <span class="dv-label">${beforeLabel} → ${afterLabel}</span>
        <span class="dv-stats">
          <span class="dv-add-stat">+${adds}</span> / <span class="dv-del-stat">-${dels}</span>
        </span>
        <span class="dv-spacer"></span>
        <button
          type="button"
          class="dv-btn ${this.diffMode === "unified" ? "active" : ""}"
          data-mode="unified"
          @click=${() => {
            this.diffMode = "unified";
          }}
        >
          ${msg("Unified")}
        </button>
        <button
          type="button"
          class="dv-btn ${this.diffMode === "split" ? "active" : ""}"
          data-mode="split"
          @click=${() => {
            this.diffMode = "split";
          }}
        >
          ${msg("Split")}
        </button>
        <button
          type="button"
          class="dv-btn"
          data-action="expand"
          @click=${() => {
            this.expanded = !this.expanded;
          }}
        >
          ${this.expanded ? msg("Collapse") : msg("Expand")}
        </button>
      </div>
      <div class="dv-body" style=${this.resizer.bodyStyle(this.expanded)}>
        ${
          this.diffMode === "unified"
            ? this.diffOps.map(
                (op) => html`
                  <div class="dv-line dv-row-${op.kind}">
                    <span class="dv-ln">${op.oldLine ?? ""}</span>
                    <span class="dv-ln">${op.newLine ?? ""}</span>
                    <span class="dv-sign"
                      >${op.kind === "add" ? "+" : op.kind === "del" ? "-" : " "}</span
                    >
                    <span>${op.text}</span>
                  </div>
                `,
              )
            : html`
                <div class="dv-split">
                  <div class="dv-split-col">
                    <div class="dv-split-head">${beforeLabel}</div>
                    ${this.diffOps
                      .filter((o) => o.kind !== "add")
                      .map(
                        (op) => html`
                          <div class="dv-split-line dv-row-${op.kind}">
                            <span class="dv-ln">${op.oldLine ?? ""}</span>
                            <span>${op.text}</span>
                          </div>
                        `,
                      )}
                  </div>
                  <div class="dv-split-col">
                    <div class="dv-split-head">${afterLabel}</div>
                    ${this.diffOps
                      .filter((o) => o.kind !== "del")
                      .map(
                        (op) => html`
                          <div class="dv-split-line dv-row-${op.kind}">
                            <span class="dv-ln">${op.newLine ?? ""}</span>
                            <span>${op.text}</span>
                          </div>
                        `,
                      )}
                  </div>
                </div>
              `
        }
      </div>
      ${this.resizer.render(this.expanded)}
    `;
  }
}

customElements.define("metamong-diff-viewer", MetamongDiffViewer);
