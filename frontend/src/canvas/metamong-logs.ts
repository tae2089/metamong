import { msg, str } from "@lit/localize";
import { LitElement, css, html, type PropertyValues } from "lit";
import { HeightResizerController, heightResizerStyles } from "../components/height-resizer";

export type LogLevel = "ERROR" | "WARN" | "INFO" | "DEBUG";

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  service: string;
  message: string;
  fields?: Record<string, unknown>;
}

const LEVELS: readonly LogLevel[] = ["ERROR", "WARN", "INFO", "DEBUG"];

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function normalizeLevel(raw: unknown): LogLevel {
  const s = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (s === "ERR" || s === "FATAL" || s === "ERROR") return "ERROR";
  if (s === "WARNING" || s === "WARN") return "WARN";
  if (s === "DBG" || s === "TRACE" || s === "DEBUG") return "DEBUG";
  return "INFO";
}

function normalizeLogsPayload(raw: unknown): { entries: LogEntry[]; valid: boolean } {
  if (!isRecord(raw) || !Array.isArray(raw.entries)) {
    return { entries: [], valid: false };
  }
  const entries: LogEntry[] = [];
  for (const item of raw.entries) {
    if (!isRecord(item)) continue;
    entries.push({
      timestamp: typeof item.timestamp === "string" ? item.timestamp : "",
      level: normalizeLevel(item.level),
      service: typeof item.service === "string" ? item.service : "",
      message: typeof item.message === "string" ? item.message : "",
      fields: isRecord(item.fields) ? item.fields : undefined,
    });
  }
  return { entries, valid: true };
}

/** Structured log viewer with level/service/keyword filters for kind "logs" cards. */
export class MetamongLogs extends LitElement {
  static override properties = {
    payload: { attribute: false },
    levelFilter: { state: true },
    serviceFilter: { state: true },
    searchQuery: { state: true },
    expandedRows: { state: true },
    copied: { state: true },
    expanded: { state: true },
  };

  declare payload: unknown;
  declare private levelFilter: "ALL" | LogLevel;
  declare private serviceFilter: string;
  declare private searchQuery: string;
  declare private expandedRows: Set<number>;
  declare private copied: boolean;
  declare private expanded: boolean;

  private entries: LogEntry[] = [];
  private valid = false;
  private copyTimer: number | undefined;
  private resizer = new HeightResizerController(this, {
    measure: () => this.shadowRoot?.querySelector(".log-list")?.clientHeight ?? 340,
  });

  constructor() {
    super();
    this.levelFilter = "ALL";
    this.serviceFilter = "ALL";
    this.searchQuery = "";
    this.expandedRows = new Set();
    this.copied = false;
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
      .log-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        background: var(--mm-panel, #131720);
        border-bottom: 1px solid var(--mm-border, #2a303b);
      }
      .log-pills {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
      }
      .log-pill,
      .log-btn {
        padding: 3px 7px;
        border-radius: 6px;
        border: 1px solid var(--mm-border, #2a303b);
        background: transparent;
        color: var(--mm-text, #e8eaed);
        font-size: 11px;
        cursor: pointer;
      }
      .log-pill.active {
        background: rgba(96, 165, 250, 0.2);
        border-color: var(--mm-accent, #60a5fa);
      }
      .log-select,
      .log-search {
        padding: 4px 8px;
        border-radius: 6px;
        border: 1px solid var(--mm-border, #2a303b);
        background: var(--mm-bg, #0d1016);
        color: var(--mm-text, #e8eaed);
        font-size: 11.5px;
      }
      .log-search {
        flex: 1 1 120px;
        max-width: 220px;
      }
      .log-spacer {
        flex: 1 1 auto;
      }
      .log-list {
        overflow: auto;
        max-height: 400px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11.5px;
      }
      :host(.expanded) .log-list {
        max-height: none;
        flex: 1 1 auto;
      }
      .log-item {
        border-bottom: 1px solid rgba(255, 255, 255, 0.05);
      }
      .log-row {
        display: grid;
        grid-template-columns: auto auto auto 1fr;
        align-items: baseline;
        gap: 8px;
        padding: 5px 8px;
        cursor: pointer;
      }
      .log-row:hover {
        background: rgba(255, 255, 255, 0.04);
      }
      .log-ts {
        color: var(--mm-muted, #9aa0a6);
        white-space: nowrap;
      }
      .log-lvl {
        padding: 1px 5px;
        border-radius: 4px;
        font-size: 10px;
        font-weight: 600;
        background: rgba(255, 255, 255, 0.08);
      }
      .log-lvl[data-level="ERROR"] {
        background: rgba(248, 113, 113, 0.18);
        color: #f87171;
      }
      .log-lvl[data-level="WARN"] {
        background: rgba(251, 191, 36, 0.18);
        color: #fbbf24;
      }
      .log-lvl[data-level="INFO"] {
        background: rgba(96, 165, 250, 0.18);
        color: #60a5fa;
      }
      .log-lvl[data-level="DEBUG"] {
        color: #9aa0a6;
      }
      .log-svc {
        color: #c4b5fd;
        white-space: nowrap;
      }
      .log-msg {
        color: var(--mm-text, #e8eaed);
        overflow-wrap: anywhere;
      }
      .log-fields {
        margin: 0 8px 6px 24px;
        padding: 6px 8px;
        border-radius: 6px;
        background: var(--mm-panel, #131720);
        border: 1px solid var(--mm-border, #2a303b);
        color: #a7f3d0;
        white-space: pre-wrap;
        overflow-x: auto;
      }
      .log-empty {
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
      const parsed = normalizeLogsPayload(this.payload);
      this.entries = parsed.entries;
      this.valid = parsed.valid;
      this.expandedRows = new Set();
    }
    if (changed.has("expanded")) {
      this.classList.toggle("expanded", this.expanded);
    }
  }

  private getFiltered(): LogEntry[] {
    const q = this.searchQuery.trim().toLowerCase();
    return this.entries.filter((e) => {
      if (this.levelFilter !== "ALL" && e.level !== this.levelFilter) return false;
      if (this.serviceFilter !== "ALL" && e.service !== this.serviceFilter) return false;
      if (!q) return true;
      const fieldsText = e.fields ? JSON.stringify(e.fields).toLowerCase() : "";
      return (
        e.message.toLowerCase().includes(q) ||
        e.service.toLowerCase().includes(q) ||
        fieldsText.includes(q)
      );
    });
  }

  private toggleRow(idx: number): void {
    const next = new Set(this.expandedRows);
    if (next.has(idx)) next.delete(idx);
    else next.add(idx);
    this.expandedRows = next;
  }

  private async copyLogs(): Promise<void> {
    const lines = this.getFiltered().map(
      (e) =>
        `${e.timestamp} [${e.level}] ${e.service ? `${e.service}: ` : ""}${e.message}${e.fields ? ` ${JSON.stringify(e.fields)}` : ""}`,
    );
    try {
      await navigator.clipboard?.writeText(lines.join("\n"));
      this.copied = true;
      if (this.copyTimer !== undefined) window.clearTimeout(this.copyTimer);
      this.copyTimer = window.setTimeout(() => {
        this.copied = false;
      }, 1500);
    } catch {
      // Clipboard unavailable.
    }
  }

  override render() {
    if (!this.valid) {
      return html`<p class="log-empty">${msg("Invalid logs payload.")}</p>`;
    }

    const services = Array.from(new Set(this.entries.map((e) => e.service).filter(Boolean)));
    const filtered = this.getFiltered();

    return html`
      <div class="log-toolbar">
        <div class="log-pills">
          <button
            type="button"
            class="log-pill ${this.levelFilter === "ALL" ? "active" : ""}"
            data-level="ALL"
            @click=${() => {
              this.levelFilter = "ALL";
            }}
          >
            ${msg(str`All (${this.entries.length})`)}
          </button>
          ${LEVELS.map((lvl) => {
            const count = this.entries.filter((e) => e.level === lvl).length;
            if (count === 0) return null;
            return html`
              <button
                type="button"
                class="log-pill ${this.levelFilter === lvl ? "active" : ""}"
                data-level=${lvl}
                @click=${() => {
                  this.levelFilter = lvl;
                }}
              >
                ${lvl} (${count})
              </button>
            `;
          })}
        </div>
        ${
          services.length > 0
            ? html`<select
                class="log-select"
                aria-label=${msg("Filter by service")}
                .value=${this.serviceFilter}
                @change=${(e: Event) => {
                  this.serviceFilter = (e.target as HTMLSelectElement).value;
                }}
              >
                <option value="ALL">${msg("All services")}</option>
                ${services.map((s) => html`<option value=${s}>${s}</option>`)}
              </select>`
            : null
        }
        <input
          class="log-search"
          type="search"
          .value=${this.searchQuery}
          placeholder=${msg("Search logs…")}
          aria-label=${msg("Search logs")}
          @input=${(e: Event) => {
            this.searchQuery = (e.target as HTMLInputElement).value;
          }}
        />
        <span class="log-spacer"></span>
        <button type="button" class="log-btn" @click=${this.copyLogs}>
          ${this.copied ? msg("Copied") : msg("Copy logs")}
        </button>
        <button
          type="button"
          class="log-btn"
          data-action="expand"
          @click=${() => {
            this.expanded = !this.expanded;
          }}
        >
          ${this.expanded ? msg("Collapse") : msg("Expand")}
        </button>
      </div>
      ${
        filtered.length === 0
          ? html`<p class="log-empty">${msg("No matching log entries.")}</p>`
          : html`
              <div class="log-list" style=${this.resizer.bodyStyle(this.expanded)}>
                ${filtered.map(
                  (entry, i) => html`
                    <div class="log-item">
                      <div class="log-row" @click=${() => entry.fields && this.toggleRow(i)}>
                        <span class="log-ts">${entry.timestamp}</span>
                        <span class="log-lvl" data-level=${entry.level}>${entry.level}</span>
                        <span class="log-svc">${entry.service}</span>
                        <span class="log-msg">${entry.message}</span>
                      </div>
                      ${
                        entry.fields && this.expandedRows.has(i)
                          ? html`<pre class="log-fields">
${JSON.stringify(entry.fields, null, 2)}</pre>`
                          : null
                      }
                    </div>
                  `,
                )}
              </div>
            `
      }
      ${this.resizer.render(this.expanded)}
    `;
  }
}

customElements.define("metamong-logs", MetamongLogs);
