import { msg } from "@lit/localize";
import { LitElement, css, html, type PropertyValues } from "lit";
import { HeightResizerController, heightResizerStyles } from "../components/height-resizer";

export type TimelineStatus = "done" | "active" | "pending" | "error";

export interface TimelineItem {
  id: string;
  title: string;
  start: string;
  end?: string;
  group?: string;
  status?: TimelineStatus;
  description?: string;
}

const VALID_STATUS = new Set<string>(["done", "active", "pending", "error"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/** Normalizes an untrusted timeline payload into typed events. */
export function normalizeTimelinePayload(raw: unknown): {
  items: TimelineItem[];
  defaultView: "list" | "gantt";
  valid: boolean;
} {
  if (!isRecord(raw) || !Array.isArray(raw.items)) {
    return { items: [], defaultView: "list", valid: false };
  }
  const items: TimelineItem[] = [];
  for (let i = 0; i < raw.items.length; i++) {
    const it = raw.items[i];
    if (!isRecord(it)) continue;
    items.push({
      id: typeof it.id === "string" && it.id ? it.id : `tl-${i + 1}`,
      title: typeof it.title === "string" ? it.title : "",
      start: typeof it.start === "string" || typeof it.start === "number" ? String(it.start) : "",
      end: typeof it.end === "string" || typeof it.end === "number" ? String(it.end) : undefined,
      group: typeof it.group === "string" && it.group ? it.group : undefined,
      status:
        typeof it.status === "string" && VALID_STATUS.has(it.status)
          ? (it.status as TimelineStatus)
          : undefined,
      description: typeof it.description === "string" ? it.description : undefined,
    });
  }
  return {
    items,
    defaultView: raw.view === "gantt" ? "gantt" : "list",
    valid: true,
  };
}

function toTimestamp(raw?: string): number | null {
  if (!raw) return null;
  const num = Number(raw);
  if (Number.isFinite(num)) return num;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Chronological milestone list & Gantt bar viewer for kind "timeline" cards. */
export class MetamongTimeline extends LitElement {
  static override properties = {
    payload: { attribute: false },
    view: { state: true },
    groupFilter: { state: true },
    expanded: { state: true },
  };

  declare payload: unknown;
  declare private view: "list" | "gantt";
  declare private groupFilter: string;
  declare private expanded: boolean;

  private items: TimelineItem[] = [];
  private valid = false;
  private resizer = new HeightResizerController(this, {
    measure: () => this.shadowRoot?.querySelector(".tl-body")?.clientHeight ?? 320,
  });

  constructor() {
    super();
    this.view = "list";
    this.groupFilter = "all";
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
      .tl-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        background: var(--mm-panel, #131720);
        border-bottom: 1px solid var(--mm-border, #2a303b);
      }
      .tl-pills {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
      }
      .tl-pill,
      .tl-btn {
        padding: 4px 8px;
        border-radius: 6px;
        border: 1px solid var(--mm-border, #2a303b);
        background: transparent;
        color: var(--mm-text, #e8eaed);
        font-size: 11px;
        cursor: pointer;
      }
      .tl-pill.active,
      .tl-btn.active {
        background: rgba(96, 165, 250, 0.2);
        border-color: var(--mm-accent, #60a5fa);
      }
      .tl-spacer {
        flex: 1 1 auto;
      }
      .tl-body {
        padding: 12px;
        overflow: auto;
        max-height: 440px;
      }
      :host(.expanded) .tl-body {
        max-height: none;
        flex: 1 1 auto;
      }
      .tl-list {
        display: flex;
        flex-direction: column;
        gap: 10px;
        border-left: 2px solid var(--mm-border, #2a303b);
        margin-left: 8px;
        padding-left: 14px;
      }
      .tl-item {
        position: relative;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid var(--mm-border, #2a303b);
        background: var(--mm-panel, #131720);
      }
      .tl-dot {
        position: absolute;
        left: -21px;
        top: 12px;
        width: 10px;
        height: 10px;
        border-radius: 999px;
        background: var(--mm-accent, #60a5fa);
        border: 2px solid var(--mm-bg, #0d1016);
      }
      .tl-dot[data-status="done"] {
        background: #34d399;
      }
      .tl-dot[data-status="active"] {
        background: #60a5fa;
      }
      .tl-dot[data-status="error"] {
        background: #f87171;
      }
      .tl-dot[data-status="pending"] {
        background: #9aa0a6;
      }
      .tl-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }
      .tl-title {
        font-weight: 600;
        color: var(--mm-text, #e8eaed);
      }
      .tl-time {
        font-size: 11px;
        color: var(--mm-muted, #9aa0a6);
        font-variant-numeric: tabular-nums;
      }
      .tl-group {
        padding: 1px 6px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        color: var(--mm-muted, #9aa0a6);
        font-size: 10px;
      }
      .tl-desc {
        margin: 4px 0 0;
        color: var(--mm-muted, #9aa0a6);
        font-size: 11.5px;
        line-height: 1.4;
      }
      .tl-gantt {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .tl-gantt-row {
        display: grid;
        grid-template-columns: 140px 1fr;
        align-items: center;
        gap: 10px;
      }
      .tl-gantt-label {
        color: var(--mm-text, #e8eaed);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .tl-gantt-track {
        position: relative;
        height: 22px;
        border-radius: 6px;
        background: var(--mm-panel, #131720);
        border: 1px solid var(--mm-border, #2a303b);
      }
      .tl-gantt-bar {
        position: absolute;
        top: 3px;
        bottom: 3px;
        border-radius: 4px;
        background: var(--mm-accent, #60a5fa);
        min-width: 8px;
      }
      .tl-gantt-bar[data-status="done"] {
        background: #34d399;
      }
      .tl-gantt-bar[data-status="error"] {
        background: #f87171;
      }
      .tl-gantt-bar[data-status="pending"] {
        background: #9aa0a6;
      }
      .tl-empty {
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
  }

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("payload")) {
      const parsed = normalizeTimelinePayload(this.payload);
      this.items = parsed.items;
      this.valid = parsed.valid;
      this.view = parsed.defaultView;
      this.groupFilter = "all";
    }
    if (changed.has("expanded")) {
      this.classList.toggle("expanded", this.expanded);
    }
  }

  private renderGantt(visible: TimelineItem[]) {
    const starts = visible.map((it) => toTimestamp(it.start));
    const ends = visible.map((it) => toTimestamp(it.end) ?? toTimestamp(it.start));
    const validTimes = [...starts, ...ends].filter((v): v is number => v !== null);
    const minT = validTimes.length > 0 ? Math.min(...validTimes) : 0;
    const maxT = validTimes.length > 0 ? Math.max(...validTimes) : 1;
    const span = maxT - minT || 1;

    return html`
      <div class="tl-gantt">
        ${visible.map((it, idx) => {
          const s = starts[idx];
          const e = ends[idx];
          const leftPct = s !== null ? ((s - minT) / span) * 100 : (idx / visible.length) * 100;
          const widthPct =
            s !== null && e !== null ? Math.max(4, ((e - s) / span) * 100) : 100 / visible.length;
          return html`
            <div class="tl-gantt-row">
              <span class="tl-gantt-label" title=${it.title}>${it.title}</span>
              <div class="tl-gantt-track" title=${it.end ? `${it.start} → ${it.end}` : it.start}>
                <div
                  class="tl-gantt-bar"
                  data-status=${it.status ?? "active"}
                  style=${`left:${Math.min(96, leftPct).toFixed(1)}%;width:${Math.min(100 - leftPct, widthPct).toFixed(1)}%`}
                ></div>
              </div>
            </div>
          `;
        })}
      </div>
      ${this.resizer.render(this.expanded)}
    `;
  }

  override render() {
    if (!this.valid || this.items.length === 0) {
      return html`<p class="tl-empty">${msg("No timeline events to display.")}</p>`;
    }

    const groups = Array.from(
      new Set(this.items.map((it) => it.group).filter((g): g is string => Boolean(g))),
    );
    const visible =
      this.groupFilter === "all"
        ? this.items
        : this.items.filter((it) => it.group === this.groupFilter);

    return html`
      <div class="tl-toolbar">
        <div class="tl-pills">
          ${
            groups.length > 0
              ? html`<button
                  type="button"
                  class="tl-pill ${this.groupFilter === "all" ? "active" : ""}"
                  @click=${() => {
                    this.groupFilter = "all";
                  }}
                >
                  ${msg("All")}
                </button>`
              : null
          }
          ${groups.map(
            (g) => html`
              <button
                type="button"
                class="tl-pill ${this.groupFilter === g ? "active" : ""}"
                @click=${() => {
                  this.groupFilter = g;
                }}
              >
                ${g}
              </button>
            `,
          )}
        </div>
        <span class="tl-spacer"></span>
        <button
          type="button"
          class="tl-btn ${this.view === "list" ? "active" : ""}"
          data-view="list"
          @click=${() => {
            this.view = "list";
          }}
        >
          ${msg("List")}
        </button>
        <button
          type="button"
          class="tl-btn ${this.view === "gantt" ? "active" : ""}"
          data-view="gantt"
          @click=${() => {
            this.view = "gantt";
          }}
        >
          ${msg("Gantt")}
        </button>
        <button
          type="button"
          class="tl-btn"
          data-action="expand"
          @click=${() => {
            this.expanded = !this.expanded;
          }}
        >
          ${this.expanded ? msg("Collapse") : msg("Expand")}
        </button>
      </div>
      <div class="tl-body" style=${this.resizer.bodyStyle(this.expanded)}>
        ${
          this.view === "gantt"
            ? this.renderGantt(visible)
            : html`
                <div class="tl-list">
                  ${visible.map(
                    (it) => html`
                      <div class="tl-item">
                        <span class="tl-dot" data-status=${it.status ?? "active"}></span>
                        <div class="tl-head">
                          <span class="tl-title">${it.title}</span>
                          <span class="tl-time">
                            ${it.end ? `${it.start} → ${it.end}` : it.start}
                          </span>
                        </div>
                        ${it.group ? html`<span class="tl-group">${it.group}</span>` : null}
                        ${it.description ? html`<p class="tl-desc">${it.description}</p>` : null}
                      </div>
                    `,
                  )}
                </div>
              `
        }
      </div>
      ${this.resizer.render(this.expanded)}
    `;
  }
}

customElements.define("metamong-timeline", MetamongTimeline);
