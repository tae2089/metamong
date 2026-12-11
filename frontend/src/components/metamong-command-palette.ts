import { msg } from "@lit/localize";
import { LitElement, css, html } from "lit";
import { matchesSearch } from "../lib/hangul-search";

export interface PaletteCommand {
  id: string;
  label: string;
  category?: string;
  shortcut?: string;
  run: () => void;
}

export class MetamongCommandPalette extends LitElement {
  static override properties = {
    commands: { attribute: false },
    query: { state: true },
    activeIndex: { state: true },
  };

  declare commands: PaletteCommand[];
  declare private query: string;
  declare private activeIndex: number;

  constructor() {
    super();
    this.commands = [];
    this.query = "";
    this.activeIndex = 0;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    void this.updateComplete.then(() => {
      this.renderRoot.querySelector<HTMLInputElement>(".palette-input")?.focus();
    });
  }

  private filtered(): PaletteCommand[] {
    const q = this.query.trim();
    if (!q) return this.commands;
    return this.commands.filter(
      (c) => matchesSearch(c.label, q) || matchesSearch(c.category ?? "", q),
    );
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private execute(cmd: PaletteCommand): void {
    this.close();
    cmd.run();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    const list = this.filtered();
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      this.close();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (list.length > 0) this.activeIndex = (this.activeIndex + 1) % list.length;
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (list.length > 0) this.activeIndex = (this.activeIndex - 1 + list.length) % list.length;
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const target = list[Math.min(this.activeIndex, list.length - 1)];
      if (target) this.execute(target);
    }
  }

  override render() {
    const list = this.filtered();
    const active = Math.min(this.activeIndex, Math.max(0, list.length - 1));
    return html`
      <div
        class="backdrop"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.close();
        }}
      >
        <div
          class="dialog"
          role="dialog"
          aria-modal="true"
          aria-label=${msg("Command palette")}
          @keydown=${this.handleKeyDown}
        >
          <input
            class="palette-input"
            type="search"
            aria-label=${msg("Search commands")}
            placeholder=${msg("Type a command or session name…")}
            .value=${this.query}
            @input=${(e: Event) => {
              this.query = (e.target as HTMLInputElement).value;
              this.activeIndex = 0;
            }}
          />
          <div class="list" role="listbox">
            ${
              list.length === 0
                ? html`<div class="empty">${msg("No matching commands")}</div>`
                : list.map(
                    (c, idx) => html`
                      <button
                        type="button"
                        role="option"
                        class="item ${idx === active ? "active" : ""}"
                        aria-selected=${idx === active ? "true" : "false"}
                        @mouseenter=${() => {
                          this.activeIndex = idx;
                        }}
                        @click=${() => this.execute(c)}
                      >
                        <span class="item-main">
                          ${c.category ? html`<span class="cat">${c.category}</span>` : ""}
                          <span class="label">${c.label}</span>
                        </span>
                        ${c.shortcut ? html`<kbd>${c.shortcut}</kbd>` : ""}
                      </button>
                    `,
                  )
            }
          </div>
        </div>
      </div>
    `;
  }

  static override styles = css`
    .backdrop {
      position: fixed;
      inset: 0;
      z-index: 60;
      display: flex;
      justify-content: center;
      align-items: flex-start;
      padding-top: 12vh;
      background: rgba(0, 0, 0, 0.5);
    }
    .dialog {
      width: min(520px, calc(100vw - 32px));
      border-radius: 12px;
      border: 1px solid var(--mm-border-strong);
      background: var(--mm-surface);
      box-shadow: 0 20px 56px rgba(0, 0, 0, 0.45);
      overflow: hidden;
    }
    .palette-input {
      width: 100%;
      box-sizing: border-box;
      padding: 12px 14px;
      border: 0;
      border-bottom: 1px solid var(--mm-border);
      background: transparent;
      color: var(--mm-text);
      font-size: 14px;
      outline: none;
    }
    .list {
      max-height: 320px;
      overflow-y: auto;
      padding: 6px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      width: 100%;
      padding: 8px 10px;
      border: 0;
      border-radius: 7px;
      background: transparent;
      color: var(--mm-text);
      font-size: 13px;
      text-align: left;
      cursor: pointer;
    }
    .item.active,
    .item:hover {
      background: var(--mm-accent-soft);
    }
    .item-main {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .cat {
      font-size: 11px;
      color: var(--mm-muted);
      flex: none;
    }
    .label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    kbd {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      padding: 2px 6px;
      border-radius: 4px;
      border: 1px solid var(--mm-border-strong);
      background: var(--mm-raised);
      color: var(--mm-muted);
      flex: none;
    }
    .empty {
      padding: 16px;
      text-align: center;
      color: var(--mm-muted);
      font-size: 12.5px;
    }
  `;
}

customElements.define("metamong-command-palette", MetamongCommandPalette);
