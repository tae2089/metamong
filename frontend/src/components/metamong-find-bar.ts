import { msg } from "@lit/localize";
import { LitElement, css, html } from "lit";
import { chevronIcon, closeIcon } from "../lib/icons";
import { controls } from "../lib/styles";

/**
 * The search bar a view floats over its top right corner (spec §4.6). It only
 * shows the query and the result position; the view that owns it finds and
 * highlights the matches.
 *
 * Events:
 * - `find-query` (detail: the query) when the text changes.
 * - `find-step` (detail: 1 or -1) for the next or previous result.
 * - `find-close` when the user closes the bar.
 */
export class MetamongFindBar extends LitElement {
  static override properties = {
    label: {},
    inputLabel: {},
    query: {},
    count: { type: Number },
    index: { type: Number },
  };

  /** The accessible name of the search region. */
  declare label: string;
  /** The accessible name of the search box. */
  declare inputLabel: string;
  /** The query the bar shows. */
  declare query: string;
  /** The number of matches found. */
  declare count: number;
  /** The current match, from 0, or -1 when the position is unknown. */
  declare index: number;

  constructor() {
    super();
    this.label = "";
    this.inputLabel = "";
    this.query = "";
    this.count = 0;
    this.index = -1;
  }

  static override styles = [
    controls,
    css`
      :host {
        display: block;
      }
      div {
        display: flex;
        align-items: center;
        gap: 2px;
        padding: 4px;
        background: var(--mm-raised);
        border: 1px solid var(--mm-border-strong);
        border-radius: 8px;
        box-shadow: 0 4px 12px rgb(0 0 0 / 30%);
      }
      input {
        width: 160px;
        font: inherit;
        color: var(--mm-text);
        background: var(--mm-pane);
        border: 1px solid var(--mm-border);
        border-radius: 6px;
        padding: 3px 6px;
      }
      small {
        min-width: 56px;
        padding: 0 4px;
        text-align: center;
        color: var(--mm-muted);
        white-space: nowrap;
      }
    `,
  ];

  /** Focuses the search box and selects its text. */
  focusInput() {
    const input = this.renderRoot.querySelector("input");
    input?.focus();
    input?.select();
  }

  private send(type: string, detail?: unknown) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  private onKeydown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.send("find-close");
      return;
    }
    if (event.key === "Enter" && event.target instanceof HTMLInputElement && !event.isComposing) {
      event.preventDefault();
      this.send("find-step", event.shiftKey ? -1 : 1);
    }
  };

  private status() {
    if (!this.query) return "";
    if (this.count === 0) return msg("No results");
    return this.index < 0 ? `${this.count}+` : `${this.index + 1} / ${this.count}`;
  }

  override render() {
    return html`<div role="search" aria-label=${this.label} @keydown=${this.onKeydown}>
      <input
        type="search"
        aria-label=${this.inputLabel}
        .value=${this.query}
        @input=${(event: Event) => this.send("find-query", (event.target as HTMLInputElement).value)}
      />
      <small role="status">${this.status()}</small>
      <button
        type="button"
        class="icon"
        aria-label=${msg("Previous result")}
        title=${msg("Previous result")}
        ?disabled=${this.count === 0}
        @click=${() => this.send("find-step", -1)}
      >
        ${chevronIcon(16, false)}
      </button>
      <button
        type="button"
        class="icon"
        aria-label=${msg("Next result")}
        title=${msg("Next result")}
        ?disabled=${this.count === 0}
        @click=${() => this.send("find-step", 1)}
      >
        ${chevronIcon(16, true)}
      </button>
      <button
        type="button"
        class="icon"
        aria-label=${msg("Close search")}
        title=${msg("Close search")}
        @click=${() => this.send("find-close")}
      >
        ${closeIcon(16)}
      </button>
    </div>`;
  }
}

customElements.define("metamong-find-bar", MetamongFindBar);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-find-bar": MetamongFindBar;
  }
}
