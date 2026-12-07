import { msg, str } from "@lit/localize";
import { LitElement, css, html, type PropertyValues } from "lit";
import { HeightResizerController, heightResizerStyles } from "../components/height-resizer";

export interface ChecklistItem {
  id: string;
  text: string;
  checked: boolean;
  group?: string;
  note?: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function normalizeChecklistPayload(raw: unknown): { items: ChecklistItem[]; valid: boolean } {
  if (!isRecord(raw) || !Array.isArray(raw.items)) {
    return { items: [], valid: false };
  }
  const items: ChecklistItem[] = [];
  for (let i = 0; i < raw.items.length; i++) {
    const it = raw.items[i];
    if (!isRecord(it)) continue;
    items.push({
      id: typeof it.id === "string" && it.id ? it.id : `cl-${i + 1}`,
      text: typeof it.text === "string" ? it.text : "",
      checked: Boolean(it.checked),
      group: typeof it.group === "string" && it.group ? it.group : undefined,
      note: typeof it.note === "string" ? it.note : undefined,
    });
  }
  return { items, valid: true };
}

/** Interactive runbook/checklist card with progress bar for kind "checklist". */
export class MetamongChecklist extends LitElement {
  static override properties = {
    payload: { attribute: false },
    items: { state: true },
    valid: { state: true },
    filter: { state: true },
    expanded: { state: true },
  };

  declare payload: unknown;
  declare private items: ChecklistItem[];
  declare private valid: boolean;
  declare private filter: "all" | "remaining" | "done";
  declare private expanded: boolean;

  private resizer = new HeightResizerController(this, {
    measure: () => this.shadowRoot?.querySelector(".cl-list")?.clientHeight ?? 320,
  });

  constructor() {
    super();
    this.items = [];
    this.valid = false;
    this.filter = "all";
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
      .cl-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        background: var(--mm-panel, #131720);
        border-bottom: 1px solid var(--mm-border, #2a303b);
      }
      .cl-progress-wrap {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .cl-bar {
        width: 90px;
        height: 6px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.1);
        overflow: hidden;
      }
      .cl-bar-fill {
        height: 100%;
        background: #34d399;
        transition: width 150ms ease;
      }
      .cl-progress-text {
        color: var(--mm-muted, #9aa0a6);
        font-size: 11px;
        font-variant-numeric: tabular-nums;
      }
      .cl-btn {
        padding: 3px 8px;
        border-radius: 6px;
        border: 1px solid var(--mm-border, #2a303b);
        background: transparent;
        color: var(--mm-text, #e8eaed);
        font-size: 11px;
        cursor: pointer;
      }
      .cl-btn.active {
        background: rgba(96, 165, 250, 0.2);
        border-color: var(--mm-accent, #60a5fa);
      }
      .cl-spacer {
        flex: 1 1 auto;
      }
      .cl-list {
        overflow: auto;
        max-height: 400px;
        padding: 8px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      :host(.expanded) .cl-list {
        max-height: none;
        flex: 1 1 auto;
      }
      .cl-item {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid var(--mm-border, #2a303b);
        background: var(--mm-panel, #131720);
      }
      .cl-row {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        cursor: pointer;
      }
      .cl-text {
        flex: 1 1 auto;
        color: var(--mm-text, #e8eaed);
        line-height: 1.4;
      }
      .cl-text.checked {
        text-decoration: line-through;
        color: var(--mm-muted, #9aa0a6);
      }
      .cl-group {
        padding: 1px 6px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        color: var(--mm-muted, #9aa0a6);
        font-size: 10px;
      }
      .cl-note {
        margin-left: 22px;
        padding: 4px 6px;
        border-radius: 5px;
        border: 1px solid rgba(255, 255, 255, 0.08);
        background: var(--mm-bg, #0d1016);
        color: var(--mm-muted, #9aa0a6);
        font-size: 11px;
        font-family: inherit;
      }
      .cl-empty {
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
      const parsed = normalizeChecklistPayload(this.payload);
      this.items = parsed.items;
      this.valid = parsed.valid;
    }
    if (changed.has("expanded")) {
      this.classList.toggle("expanded", this.expanded);
    }
  }

  private emitEdit(): void {
    this.dispatchEvent(
      new CustomEvent("metamong-payload-edit", {
        detail: { payload: { items: this.items } },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private toggleItem(id: string): void {
    this.items = this.items.map((it) => (it.id === id ? { ...it, checked: !it.checked } : it));
    this.emitEdit();
  }

  private updateNote(id: string, note: string): void {
    this.items = this.items.map((it) => (it.id === id ? { ...it, note } : it));
    this.emitEdit();
  }

  override render() {
    if (!this.valid || this.items.length === 0) {
      return html`<p class="cl-empty">${msg("No checklist items to display.")}</p>`;
    }

    const total = this.items.length;
    const done = this.items.filter((it) => it.checked).length;
    const pct = Math.round((done / total) * 100);
    const visible = this.items.filter((it) =>
      this.filter === "remaining" ? !it.checked : this.filter === "done" ? it.checked : true,
    );

    return html`
      <div class="cl-toolbar">
        <div class="cl-progress-wrap">
          <div class="cl-bar">
            <div class="cl-bar-fill" style=${`width:${pct}%`}></div>
          </div>
          <span class="cl-progress-text">${msg(str`${done} / ${total} (${pct}%)`)}</span>
        </div>
        <button
          type="button"
          class="cl-btn ${this.filter === "all" ? "active" : ""}"
          data-filter="all"
          @click=${() => {
            this.filter = "all";
          }}
        >
          ${msg("All")}
        </button>
        <button
          type="button"
          class="cl-btn ${this.filter === "remaining" ? "active" : ""}"
          data-filter="remaining"
          @click=${() => {
            this.filter = "remaining";
          }}
        >
          ${msg("Remaining")}
        </button>
        <button
          type="button"
          class="cl-btn ${this.filter === "done" ? "active" : ""}"
          data-filter="done"
          @click=${() => {
            this.filter = "done";
          }}
        >
          ${msg("Done")}
        </button>
        <span class="cl-spacer"></span>
        <button
          type="button"
          class="cl-btn"
          data-action="expand"
          @click=${() => {
            this.expanded = !this.expanded;
          }}
        >
          ${this.expanded ? msg("Collapse") : msg("Expand")}
        </button>
      </div>
      <div class="cl-list" style=${this.resizer.bodyStyle(this.expanded)}>
        ${visible.map(
          (item) => html`
            <div class="cl-item">
              <label class="cl-row">
                <input
                  type="checkbox"
                  .checked=${item.checked}
                  @change=${() => this.toggleItem(item.id)}
                />
                <span class="cl-text ${item.checked ? "checked" : ""}">${item.text}</span>
                ${item.group ? html`<span class="cl-group">${item.group}</span>` : null}
              </label>
              <input
                class="cl-note"
                type="text"
                .value=${item.note ?? ""}
                placeholder=${msg("Add note…")}
                aria-label=${msg("Item note")}
                @change=${(e: Event) =>
                  this.updateNote(item.id, (e.target as HTMLInputElement).value)}
              />
            </div>
          `,
        )}
      </div>
      ${this.resizer.render(this.expanded)}
    `;
  }
}

customElements.define("metamong-checklist", MetamongChecklist);
