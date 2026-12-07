import { msg } from "@lit/localize";
import { LitElement, css, html, type PropertyValues } from "lit";
import { HeightResizerController, heightResizerStyles } from "../components/height-resizer";

export interface CalendarEvent {
  id: string;
  title: string;
  date: string;
  time?: string;
  color?: string;
  category?: string;
  description?: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function parseYearMonth(raw?: unknown): { year: number; month: number } {
  if (typeof raw === "string") {
    const m = /^(\d{4})-(\d{1,2})/.exec(raw.trim());
    if (m) {
      const y = Number(m[1]);
      const mo = Number(m[2]);
      if (y >= 1970 && y <= 2100 && mo >= 1 && mo <= 12) {
        return { year: y, month: mo - 1 };
      }
    }
  }
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function normalizeCalendarPayload(raw: unknown): {
  events: CalendarEvent[];
  year: number;
  month: number;
  valid: boolean;
} {
  if (!isRecord(raw) || !Array.isArray(raw.events)) {
    return { events: [], year: 2026, month: 0, valid: false };
  }
  const events: CalendarEvent[] = [];
  for (let i = 0; i < raw.events.length; i++) {
    const ev = raw.events[i];
    if (!isRecord(ev)) continue;
    events.push({
      id: typeof ev.id === "string" && ev.id ? ev.id : `ev-${i + 1}`,
      title: typeof ev.title === "string" ? ev.title : "",
      date: typeof ev.date === "string" ? ev.date.slice(0, 10) : "",
      time: typeof ev.time === "string" ? ev.time : undefined,
      color: typeof ev.color === "string" ? ev.color : undefined,
      category: typeof ev.category === "string" && ev.category ? ev.category : undefined,
      description: typeof ev.description === "string" ? ev.description : undefined,
    });
  }
  const ym = parseYearMonth(raw.month ?? events[0]?.date);
  return { events, year: ym.year, month: ym.month, valid: true };
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** Monthly grid calendar with day detail drawer for kind "calendar" cards. */
export class MetamongCalendar extends LitElement {
  static override properties = {
    payload: { attribute: false },
    year: { state: true },
    month: { state: true },
    selectedDate: { state: true },
    categoryFilter: { state: true },
    expanded: { state: true },
  };

  declare payload: unknown;
  declare private year: number;
  declare private month: number;
  declare private selectedDate: string;
  declare private categoryFilter: string;
  declare private expanded: boolean;

  private events: CalendarEvent[] = [];
  private valid = false;
  private resizer = new HeightResizerController(this, {
    measure: () => this.shadowRoot?.querySelector(".cal-wrap")?.clientHeight ?? 360,
  });

  constructor() {
    super();
    const now = new Date();
    this.year = now.getFullYear();
    this.month = now.getMonth();
    this.selectedDate = "";
    this.categoryFilter = "all";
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
      .cal-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        background: var(--mm-panel, #131720);
        border-bottom: 1px solid var(--mm-border, #2a303b);
      }
      .cal-month-label {
        font-weight: 600;
        color: var(--mm-text, #e8eaed);
        font-variant-numeric: tabular-nums;
        min-width: 64px;
        text-align: center;
      }
      .cal-btn {
        padding: 3px 8px;
        border-radius: 6px;
        border: 1px solid var(--mm-border, #2a303b);
        background: transparent;
        color: var(--mm-text, #e8eaed);
        font-size: 11px;
        cursor: pointer;
      }
      .cal-btn.active {
        background: rgba(96, 165, 250, 0.2);
        border-color: var(--mm-accent, #60a5fa);
      }
      .cal-spacer {
        flex: 1 1 auto;
      }
      .cal-wrap {
        overflow: auto;
        max-height: 440px;
        padding: 8px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      :host(.expanded) .cal-wrap {
        max-height: none;
        flex: 1 1 auto;
      }
      .cal-grid {
        display: grid;
        grid-template-columns: repeat(7, minmax(0, 1fr));
        gap: 4px;
      }
      .cal-dow {
        text-align: center;
        font-size: 10.5px;
        font-weight: 600;
        color: var(--mm-muted, #9aa0a6);
        padding-bottom: 4px;
      }
      .cal-cell {
        min-height: 62px;
        padding: 4px;
        border-radius: 6px;
        border: 1px solid var(--mm-border, #2a303b);
        background: var(--mm-panel, #131720);
        display: flex;
        flex-direction: column;
        gap: 3px;
        cursor: pointer;
        text-align: left;
      }
      .cal-cell.selected {
        border-color: var(--mm-accent, #60a5fa);
      }
      .cal-cell.outside {
        opacity: 0.35;
      }
      .cal-day-num {
        font-size: 11px;
        color: var(--mm-muted, #9aa0a6);
        font-variant-numeric: tabular-nums;
      }
      .cal-chip {
        padding: 1px 4px;
        border-radius: 4px;
        background: rgba(96, 165, 250, 0.2);
        color: #93c5fd;
        font-size: 10px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .cal-details {
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid var(--mm-border, #2a303b);
        background: var(--mm-panel, #131720);
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .cal-detail-title {
        font-weight: 600;
        color: var(--mm-text, #e8eaed);
      }
      .cal-detail-meta {
        color: var(--mm-muted, #9aa0a6);
        font-size: 11px;
      }
      .cal-empty {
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
      const parsed = normalizeCalendarPayload(this.payload);
      this.events = parsed.events;
      this.year = parsed.year;
      this.month = parsed.month;
      this.valid = parsed.valid;
      this.selectedDate = "";
      this.categoryFilter = "all";
    }
    if (changed.has("expanded")) {
      this.classList.toggle("expanded", this.expanded);
    }
  }

  private shiftMonth(delta: number): void {
    const d = new Date(this.year, this.month + delta, 1);
    this.year = d.getFullYear();
    this.month = d.getMonth();
  }

  override render() {
    if (!this.valid) {
      return html`<p class="cal-empty">${msg("Invalid calendar payload.")}</p>`;
    }

    const categories = Array.from(
      new Set(this.events.map((e) => e.category).filter((c): c is string => Boolean(c))),
    );
    const visibleEvents =
      this.categoryFilter === "all"
        ? this.events
        : this.events.filter((e) => e.category === this.categoryFilter);

    const byDate = new Map<string, CalendarEvent[]>();
    for (const ev of visibleEvents) {
      const list = byDate.get(ev.date) ?? [];
      list.push(ev);
      byDate.set(ev.date, list);
    }

    const firstDow = new Date(this.year, this.month, 1).getDay();
    const daysInMonth = new Date(this.year, this.month + 1, 0).getDate();
    const cells: Array<{ date: string; day: number; outside: boolean }> = [];
    for (let i = 0; i < firstDow; i++) {
      cells.push({ date: "", day: 0, outside: true });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const date = `${this.year}-${pad2(this.month + 1)}-${pad2(d)}`;
      cells.push({ date, day: d, outside: false });
    }

    const selectedEvents = this.selectedDate ? (byDate.get(this.selectedDate) ?? []) : [];

    return html`
      <div class="cal-toolbar">
        <button type="button" class="cal-btn" @click=${() => this.shiftMonth(-1)}>←</button>
        <span class="cal-month-label">${this.year}-${pad2(this.month + 1)}</span>
        <button
          type="button"
          class="cal-btn"
          data-action="next-month"
          @click=${() => this.shiftMonth(1)}
        >
          →
        </button>
        <button
          type="button"
          class="cal-btn"
          @click=${() => {
            const now = new Date();
            this.year = now.getFullYear();
            this.month = now.getMonth();
          }}
        >
          ${msg("Today")}
        </button>
        ${categories.map(
          (cat) => html`
            <button
              type="button"
              class="cal-btn ${this.categoryFilter === cat ? "active" : ""}"
              @click=${() => {
                this.categoryFilter = this.categoryFilter === cat ? "all" : cat;
              }}
            >
              ${cat}
            </button>
          `,
        )}
        <span class="cal-spacer"></span>
        <button
          type="button"
          class="cal-btn"
          data-action="expand"
          @click=${() => {
            this.expanded = !this.expanded;
          }}
        >
          ${this.expanded ? msg("Collapse") : msg("Expand")}
        </button>
      </div>
      <div class="cal-wrap" style=${this.resizer.bodyStyle(this.expanded)}>
        <div class="cal-grid">
          ${WEEKDAYS.map((w) => html`<div class="cal-dow">${w}</div>`)}
          ${cells.map((cell) => {
            if (cell.outside) {
              return html`<div class="cal-cell outside"></div>`;
            }
            const dayEvents = byDate.get(cell.date) ?? [];
            return html`
              <button
                type="button"
                class="cal-cell ${this.selectedDate === cell.date ? "selected" : ""}"
                data-date=${cell.date}
                @click=${() => {
                  this.selectedDate = cell.date;
                }}
              >
                <span class="cal-day-num">${cell.day}</span>
                ${dayEvents
                  .slice(0, 3)
                  .map(
                    (ev) => html`
                      <span
                        class="cal-chip"
                        style=${ev.color ? `background:${ev.color}33;color:${ev.color}` : ""}
                        title=${ev.title}
                      >
                        ${ev.time ? `${ev.time} ` : ""}${ev.title}
                      </span>
                    `,
                  )}
              </button>
            `;
          })}
        </div>
        ${
          this.selectedDate
            ? html`
                <div class="cal-details">
                  <div class="cal-detail-title">${this.selectedDate}</div>
                  ${
                    selectedEvents.length === 0
                      ? html`<div class="cal-detail-meta">${msg("No events on this day.")}</div>`
                      : selectedEvents.map(
                          (ev) => html`
                            <div>
                              <div class="cal-detail-title">
                                ${ev.time ? `${ev.time} · ` : ""}${ev.title}
                              </div>
                              ${
                                ev.description
                                  ? html`<div class="cal-detail-meta">${ev.description}</div>`
                                  : null
                              }
                            </div>
                          `,
                        )
                  }
                </div>
              `
            : null
        }
      </div>
      ${this.resizer.render(this.expanded)}
    `;
  }
}

customElements.define("metamong-calendar", MetamongCalendar);
