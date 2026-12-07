import { msg } from "@lit/localize";
import { LitElement, css, html, type PropertyValues } from "lit";
import { HeightResizerController, heightResizerStyles } from "../components/height-resizer";

export type KanbanPriority = "high" | "medium" | "low";

export interface KanbanCard {
  id: string;
  title: string;
  description?: string;
  tag?: string;
  priority?: KanbanPriority;
  assignee?: string;
}

export interface KanbanColumn {
  id: string;
  title: string;
  color?: string;
  cards: KanbanCard[];
}

const VALID_PRIORITY = new Set<string>(["high", "medium", "low"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/** Normalizes an untrusted Kanban payload into mutable column/card lists. */
export function normalizeKanbanPayload(raw: unknown): { columns: KanbanColumn[]; valid: boolean } {
  if (!isRecord(raw) || !Array.isArray(raw.columns)) {
    return { columns: [], valid: false };
  }
  const columns: KanbanColumn[] = [];
  for (let i = 0; i < raw.columns.length; i++) {
    const col = raw.columns[i];
    if (!isRecord(col)) continue;
    const colId = typeof col.id === "string" && col.id ? col.id : `col-${i + 1}`;
    const title = typeof col.title === "string" && col.title ? col.title : colId;
    const rawCards = Array.isArray(col.cards) ? col.cards : [];
    const cards: KanbanCard[] = [];
    for (let j = 0; j < rawCards.length; j++) {
      const c = rawCards[j];
      if (!isRecord(c)) continue;
      cards.push({
        id: typeof c.id === "string" && c.id ? c.id : `${colId}-card-${j + 1}`,
        title: typeof c.title === "string" ? c.title : "",
        description: typeof c.description === "string" ? c.description : undefined,
        tag: typeof c.tag === "string" ? c.tag : undefined,
        priority:
          typeof c.priority === "string" && VALID_PRIORITY.has(c.priority)
            ? (c.priority as KanbanPriority)
            : undefined,
        assignee: typeof c.assignee === "string" ? c.assignee : undefined,
      });
    }
    columns.push({
      id: colId,
      title,
      color: typeof col.color === "string" ? col.color : undefined,
      cards,
    });
  }
  return { columns, valid: true };
}

/** Interactive drag-and-drop Kanban board for kind "kanban" surface cards. */
export class MetamongKanban extends LitElement {
  static override properties = {
    payload: { attribute: false },
    columns: { state: true },
    valid: { state: true },
    searchQuery: { state: true },
    priorityFilter: { state: true },
    draggedCard: { state: true },
    dropColId: { state: true },
    expanded: { state: true },
  };

  declare payload: unknown;
  declare private columns: KanbanColumn[];
  declare private valid: boolean;
  declare private searchQuery: string;
  declare private priorityFilter: string;
  declare private draggedCard: { cardId: string; fromColId: string } | null;
  declare private dropColId: string;
  declare private expanded: boolean;

  private resizer = new HeightResizerController(this, {
    measure: () => this.shadowRoot?.querySelector(".kb-board")?.clientHeight ?? 360,
  });

  constructor() {
    super();
    this.columns = [];
    this.valid = false;
    this.searchQuery = "";
    this.priorityFilter = "all";
    this.draggedCard = null;
    this.dropColId = "";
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
      .kb-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        background: var(--mm-panel, #131720);
        border-bottom: 1px solid var(--mm-border, #2a303b);
      }
      .kb-search,
      .kb-select {
        padding: 4px 8px;
        border-radius: 6px;
        border: 1px solid var(--mm-border, #2a303b);
        background: var(--mm-bg, #0d1016);
        color: var(--mm-text, #e8eaed);
        font-size: 12px;
      }
      .kb-search {
        flex: 1 1 130px;
        max-width: 240px;
      }
      .kb-spacer {
        flex: 1 1 auto;
      }
      .kb-btn {
        padding: 4px 8px;
        border-radius: 6px;
        border: 1px solid var(--mm-border, #2a303b);
        background: transparent;
        color: var(--mm-text, #e8eaed);
        font-size: 11px;
        cursor: pointer;
      }
      .kb-btn:hover {
        background: rgba(255, 255, 255, 0.08);
      }
      .kb-board {
        display: flex;
        gap: 10px;
        padding: 10px;
        overflow-x: auto;
        align-items: flex-start;
        max-height: 460px;
        overflow-y: auto;
      }
      :host(.expanded) .kb-board {
        max-height: none;
        flex: 1 1 auto;
      }
      .kb-col {
        flex: 1 0 210px;
        min-width: 210px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 8px;
        border-radius: 8px;
        border: 1px solid var(--mm-border, #2a303b);
        background: var(--mm-panel, #131720);
      }
      .kb-col.drop-over {
        border-color: var(--mm-accent, #60a5fa);
        background: rgba(96, 165, 250, 0.08);
      }
      .kb-col-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-weight: 600;
        color: var(--mm-text, #e8eaed);
      }
      .kb-col-title {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .kb-col-dot {
        width: 8px;
        height: 8px;
        border-radius: 999px;
        background: var(--mm-accent, #60a5fa);
      }
      .kb-count {
        padding: 1px 6px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        color: var(--mm-muted, #9aa0a6);
        font-size: 11px;
        font-variant-numeric: tabular-nums;
      }
      .kb-cards {
        display: flex;
        flex-direction: column;
        gap: 6px;
        min-height: 36px;
      }
      .kb-card {
        display: flex;
        flex-direction: column;
        gap: 5px;
        padding: 8px 9px;
        border-radius: 6px;
        border: 1px solid var(--mm-border, #2a303b);
        background: var(--mm-bg, #0d1016);
        cursor: grab;
      }
      .kb-card:hover {
        border-color: rgba(255, 255, 255, 0.22);
      }
      .kb-card-title {
        font-weight: 600;
        color: var(--mm-text, #e8eaed);
        overflow-wrap: anywhere;
      }
      .kb-card-desc {
        margin: 0;
        color: var(--mm-muted, #9aa0a6);
        font-size: 11px;
        line-height: 1.4;
        overflow-wrap: anywhere;
      }
      .kb-card-foot {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
      }
      .kb-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
      }
      .kb-chip {
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 10px;
        background: rgba(255, 255, 255, 0.08);
        color: var(--mm-muted, #9aa0a6);
      }
      .kb-chip[data-priority="high"] {
        background: rgba(248, 113, 113, 0.16);
        color: #f87171;
      }
      .kb-chip[data-priority="medium"] {
        background: rgba(251, 191, 36, 0.16);
        color: #fbbf24;
      }
      .kb-chip[data-priority="low"] {
        background: rgba(52, 211, 153, 0.16);
        color: #34d399;
      }
      .kb-moves {
        display: flex;
        gap: 2px;
      }
      .kb-move {
        padding: 1px 5px;
        border-radius: 4px;
        border: 1px solid var(--mm-border, #2a303b);
        background: transparent;
        color: var(--mm-muted, #9aa0a6);
        font-size: 10px;
        cursor: pointer;
      }
      .kb-move:hover {
        color: var(--mm-text, #e8eaed);
        background: rgba(255, 255, 255, 0.08);
      }
      .kb-empty {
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
      const parsed = normalizeKanbanPayload(this.payload);
      this.columns = parsed.columns;
      this.valid = parsed.valid;
    }
    if (changed.has("expanded")) {
      this.classList.toggle("expanded", this.expanded);
    }
  }

  private matchesFilter(card: KanbanCard): boolean {
    if (this.priorityFilter !== "all" && card.priority !== this.priorityFilter) {
      return false;
    }
    const q = this.searchQuery.trim().toLowerCase();
    if (!q) return true;
    return [card.title, card.description, card.tag, card.assignee].some(
      (f) => f && f.toLowerCase().includes(q),
    );
  }

  private moveCard(cardId: string, fromColId: string, toColId: string): void {
    if (fromColId === toColId) return;
    let moved: KanbanCard | undefined;
    const nextCols = this.columns.map((col) => {
      if (col.id !== fromColId) return col;
      const remaining = col.cards.filter((c) => {
        if (c.id === cardId && !moved) {
          moved = c;
          return false;
        }
        return true;
      });
      return { ...col, cards: remaining };
    });
    if (!moved) return;
    const cardToInsert = moved;
    this.columns = nextCols.map((col) =>
      col.id === toColId ? { ...col, cards: [...col.cards, cardToInsert] } : col,
    );
    this.dispatchEvent(
      new CustomEvent("metamong-payload-edit", {
        detail: { payload: { columns: this.columns } },
        bubbles: true,
        composed: true,
      }),
    );
  }

  override render() {
    if (!this.valid || this.columns.length === 0) {
      return html`<p class="kb-empty">${msg("No Kanban columns to display.")}</p>`;
    }

    return html`
      <div class="kb-toolbar">
        <input
          class="kb-search"
          type="search"
          .value=${this.searchQuery}
          placeholder=${msg("Filter cards…")}
          aria-label=${msg("Filter cards")}
          @input=${(e: Event) => {
            this.searchQuery = (e.target as HTMLInputElement).value;
          }}
        />
        <select
          class="kb-select"
          aria-label=${msg("Filter by priority")}
          .value=${this.priorityFilter}
          @change=${(e: Event) => {
            this.priorityFilter = (e.target as HTMLSelectElement).value;
          }}
        >
          <option value="all">${msg("All priorities")}</option>
          <option value="high">${msg("High")}</option>
          <option value="medium">${msg("Medium")}</option>
          <option value="low">${msg("Low")}</option>
        </select>
        <span class="kb-spacer"></span>
        <button
          type="button"
          class="kb-btn"
          data-action="expand"
          aria-pressed=${this.expanded}
          @click=${() => {
            this.expanded = !this.expanded;
          }}
        >
          ${this.expanded ? msg("Collapse") : msg("Expand")}
        </button>
      </div>
      <div class="kb-board" style=${this.resizer.bodyStyle(this.expanded)}>
        ${this.columns.map((col, colIndex) => {
          const visibleCards = col.cards.filter((c) => this.matchesFilter(c));
          return html`
            <div
              class="kb-col ${this.dropColId === col.id ? "drop-over" : ""}"
              @dragover=${(e: DragEvent) => {
                e.preventDefault();
                this.dropColId = col.id;
              }}
              @dragleave=${() => {
                if (this.dropColId === col.id) this.dropColId = "";
              }}
              @drop=${(e: DragEvent) => {
                e.preventDefault();
                this.dropColId = "";
                if (this.draggedCard) {
                  this.moveCard(this.draggedCard.cardId, this.draggedCard.fromColId, col.id);
                  this.draggedCard = null;
                }
              }}
            >
              <div class="kb-col-head">
                <span class="kb-col-title">
                  <span
                    class="kb-col-dot"
                    style=${col.color ? `background:${col.color}` : ""}
                  ></span>
                  <span>${col.title}</span>
                </span>
                <span class="kb-count">${visibleCards.length}</span>
              </div>
              <div class="kb-cards">
                ${visibleCards.map(
                  (card) => html`
                    <div
                      class="kb-card"
                      draggable="true"
                      @dragstart=${() => {
                        this.draggedCard = { cardId: card.id, fromColId: col.id };
                      }}
                      @dragend=${() => {
                        this.draggedCard = null;
                        this.dropColId = "";
                      }}
                    >
                      <div class="kb-card-title">${card.title}</div>
                      ${card.description ? html`<p class="kb-card-desc">${card.description}</p>` : null}
                      <div class="kb-card-foot">
                        <div class="kb-chips">
                          ${
                            card.priority
                              ? html`<span class="kb-chip" data-priority=${card.priority}
                                  >${card.priority}</span
                                >`
                              : null
                          }
                          ${card.tag ? html`<span class="kb-chip">${card.tag}</span>` : null}
                          ${card.assignee ? html`<span class="kb-chip">${card.assignee}</span>` : null}
                        </div>
                        <div class="kb-moves">
                          ${
                            colIndex > 0
                              ? html`<button
                                  type="button"
                                  class="kb-move"
                                  data-action="move-left"
                                  aria-label=${msg("Move card left")}
                                  @click=${() =>
                                    this.moveCard(card.id, col.id, this.columns[colIndex - 1].id)}
                                >
                                  ←
                                </button>`
                              : null
                          }
                          ${
                            colIndex < this.columns.length - 1
                              ? html`<button
                                  type="button"
                                  class="kb-move"
                                  data-action="move-right"
                                  aria-label=${msg("Move card right")}
                                  @click=${() =>
                                    this.moveCard(card.id, col.id, this.columns[colIndex + 1].id)}
                                >
                                  →
                                </button>`
                              : null
                          }
                        </div>
                      </div>
                    </div>
                  `,
                )}
              </div>
            </div>
          `;
        })}
      </div>
      ${this.resizer.render(this.expanded)}
    `;
  }
}

customElements.define("metamong-kanban", MetamongKanban);
