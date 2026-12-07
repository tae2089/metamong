import { msg } from "@lit/localize";
import { LitElement, css, html } from "lit";
import {
  type ChatDisplay,
  changeDisplay,
  displayChangeEvent,
  loadDisplay,
  parseDisplay,
} from "../chat/chat-display";
import { gearIcon } from "../lib/icons";
import { controls } from "../lib/styles";

/**
 * The gear in the agent panel head that opens the chat display settings
 * (spec §4.6): text size and chat width. A choice applies to every open chat
 * through chat-display, so the menu sends no events of its own.
 */
export class MetamongDisplayMenu extends LitElement {
  static override properties = {
    open: { state: true },
    display: { state: true },
  };

  declare private open: boolean;
  declare private display: ChatDisplay;

  constructor() {
    super();
    this.open = false;
    this.display = loadDisplay();
    // On the host so Escape also closes the menu while the gear has focus.
    this.addEventListener("keydown", this.onKeydown);
  }

  static override styles = [
    controls,
    css`
      :host {
        position: relative;
        display: inline-block;
      }
      [role="group"] {
        position: absolute;
        top: calc(100% + 4px);
        right: 0;
        z-index: 3;
        display: grid;
        gap: 8px;
        min-width: 160px;
        padding: 8px;
        background: var(--mm-raised);
        border: 1px solid var(--mm-border-strong);
        border-radius: 8px;
        box-shadow: 0 4px 12px rgb(0 0 0 / 30%);
      }
      fieldset {
        display: grid;
        gap: 2px;
        margin: 0;
        padding: 0;
        border: 0;
      }
      legend {
        padding: 0 6px 4px;
        font-size: 11px;
        color: var(--mm-muted);
      }
      label {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 4px 6px;
        border-radius: 6px;
        font-size: 12px;
        cursor: pointer;
      }
      label:hover {
        background: var(--mm-surface);
      }
      input {
        margin: 0;
        accent-color: var(--mm-accent);
      }
    `,
  ];

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener(displayChangeEvent, this.onDisplayChange);
    window.addEventListener("pointerdown", this.onOutsidePointer);
  }

  override disconnectedCallback() {
    window.removeEventListener(displayChangeEvent, this.onDisplayChange);
    window.removeEventListener("pointerdown", this.onOutsidePointer);
    super.disconnectedCallback();
  }

  override render() {
    const label = msg("Display settings");
    return html`<button
        type="button"
        class="icon"
        aria-label=${label}
        title=${label}
        aria-expanded=${this.open ? "true" : "false"}
        @click=${this.toggle}
      >
        ${gearIcon(16)}
      </button>
      ${
        this.open
          ? html`<div role="group" aria-label=${label}>
              ${this.renderChoices("fontSize", msg("Text size"), [
                ["small", msg("Small")],
                ["normal", msg("Normal")],
                ["large", msg("Large")],
              ])}
              ${this.renderChoices("width", msg("Chat width"), [
                ["narrow", msg("Narrow")],
                ["normal", msg("Normal")],
                ["wide", msg("Wide")],
              ])}
            </div>`
          : null
      }`;
  }

  private renderChoices(field: keyof ChatDisplay, legend: string, choices: [string, string][]) {
    return html`<fieldset>
      <legend>${legend}</legend>
      ${choices.map(
        ([value, text]) =>
          html`<label>
            <input
              type="radio"
              name=${field}
              .value=${value}
              .checked=${this.display[field] === value}
              @change=${() => changeDisplay(parseDisplay({ ...this.display, [field]: value }))}
            />
            ${text}
          </label>`,
      )}
    </fieldset>`;
  }

  private toggle = (event: Event) => {
    // WebKit does not focus a clicked button, and Escape is handled on the host.
    (event.currentTarget as HTMLElement).focus();
    this.open = !this.open;
  };

  private close() {
    this.open = false;
  }

  private onKeydown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !this.open) return;
    event.stopPropagation();
    this.close();
    void this.updateComplete.then(() => this.renderRoot.querySelector("button")?.focus());
  };

  private onOutsidePointer = (event: Event) => {
    if (this.open && !event.composedPath().includes(this)) this.close();
  };

  private onDisplayChange = (event: Event) => {
    this.display = parseDisplay((event as CustomEvent<unknown>).detail);
  };
}

declare global {
  interface HTMLElementTagNameMap {
    "metamong-display-menu": MetamongDisplayMenu;
  }
}

customElements.define("metamong-display-menu", MetamongDisplayMenu);
