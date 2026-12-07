import { msg, str } from "@lit/localize";
import { LitElement, css, html, svg } from "lit";
import { controls } from "../lib/styles";
import { renderRateDetail, usagePercent } from "../lib/usage";
import type { SessionUsage } from "../lib/wails";

/**
 * The context ring in the composer (spec §4.6). The ring fills by the share of
 * the context window in use; opening it lists the context, the account usage
 * windows and the input tokens of the last request.
 *
 * Events:
 * - `open-context` when the user asks for context details.
 */
export class MetamongUsageRing extends LitElement {
  static override properties = {
    usage: { attribute: false },
    contextTokens: { type: Number },
    canOpenDetails: { type: Boolean },
    open: { state: true },
  };

  /** The usage Claude last reported, if any. */
  declare usage?: SessionUsage;
  /** Input tokens of the last request, or 0 when unknown. */
  declare contextTokens: number;
  /** Whether context details can open now (Claude is idle). */
  declare canOpenDetails: boolean;
  declare private open: boolean;

  constructor() {
    super();
    this.contextTokens = 0;
    this.canOpenDetails = false;
    this.open = false;
    // On the host so Escape also closes the panel while the ring has focus.
    this.addEventListener("keydown", this.onKeydown);
  }

  static override styles = [
    controls,
    css`
      :host {
        position: relative;
        display: inline-block;
      }
      circle {
        fill: none;
        stroke-width: 2;
      }
      .track {
        stroke: var(--mm-border-strong);
      }
      .used {
        stroke: var(--mm-accent);
        stroke-linecap: round;
      }
      [role="group"] {
        position: absolute;
        bottom: calc(100% + 6px);
        left: 0;
        z-index: 3;
        display: grid;
        gap: 6px;
        min-width: 220px;
        padding: 10px 12px;
        background: var(--mm-raised);
        border: 1px solid var(--mm-border-strong);
        border-radius: 8px;
        box-shadow: 0 4px 12px rgb(0 0 0 / 30%);
        font-size: 12px;
      }
      ul {
        display: grid;
        gap: 4px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      small {
        display: block;
        font-size: 11px;
        color: var(--mm-muted);
      }
      .details {
        justify-self: start;
        font-size: 12px;
      }
    `,
  ];

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("pointerdown", this.onOutsidePointer);
  }

  override disconnectedCallback() {
    window.removeEventListener("pointerdown", this.onOutsidePointer);
    super.disconnectedCallback();
  }

  override willUpdate() {
    // A ring that disappears, as when the session changes, comes back closed.
    if (!this.usage && !this.contextTokens) this.open = false;
  }

  override render() {
    const context = this.usage?.context_window;
    const used = context?.used_percentage;
    if (!this.usage && !this.contextTokens) return null;
    const contextLine =
      context && used !== undefined
        ? msg(
            str`Context ${usagePercent(used)} · limit ${context.context_window_size.toLocaleString()} tokens`,
          )
        : null;
    const label = msg("Context usage");
    return html`<button
        type="button"
        class="icon"
        aria-label=${label}
        title=${contextLine ?? label}
        aria-expanded=${this.open ? "true" : "false"}
        @click=${this.toggle}
      >
        ${renderRing(used)}
      </button>
      ${
        this.open
          ? html`<div role="group" aria-label=${msg("Claude usage")}>
              <ul>
                ${contextLine ? html`<li>${contextLine}</li>` : null}
                ${renderRateDetail(msg("5 hours"), this.usage?.rate_limits?.five_hour)}
                ${renderRateDetail(msg("7 days"), this.usage?.rate_limits?.seven_day)}
                ${
                  this.contextTokens
                    ? html`<li
                        title=${msg(
                          "Input tokens of the last request Claude recorded, including cached input.",
                        )}
                      >
                        ${msg(str`Last request input · ${this.contextTokens.toLocaleString()} tokens`)}
                      </li>`
                    : null
                }
              </ul>
              <button
                type="button"
                class="outline details"
                ?disabled=${!this.canOpenDetails}
                @click=${this.openDetails}
              >
                ${msg("Context details")}
              </button>
            </div>`
          : null
      }`;
  }

  private toggle = (event: Event) => {
    // WebKit does not focus a clicked button, and Escape is handled on the host.
    (event.currentTarget as HTMLElement).focus();
    this.open = !this.open;
  };

  private openDetails = () => {
    this.open = false;
    this.dispatchEvent(new CustomEvent("open-context"));
  };

  private onKeydown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !this.open) return;
    event.stopPropagation();
    this.open = false;
    void this.updateComplete.then(() => this.renderRoot.querySelector("button")?.focus());
  };

  private onOutsidePointer = (event: Event) => {
    if (this.open && !event.composedPath().includes(this)) this.open = false;
  };
}

/** A 16px ring, filled clockwise from the top by the used percentage. */
function renderRing(used?: number) {
  const radius = 6;
  const length = 2 * Math.PI * radius;
  const share = Math.min(Math.max(used ?? 0, 0), 100) / 100;
  return svg`<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <circle class="track" cx="8" cy="8" r=${radius} />
    <circle
      class="used"
      cx="8"
      cy="8"
      r=${radius}
      stroke-dasharray=${`${String(share * length)} ${String(length)}`}
      transform="rotate(-90 8 8)"
    />
  </svg>`;
}

declare global {
  interface HTMLElementTagNameMap {
    "metamong-usage-ring": MetamongUsageRing;
  }
}

customElements.define("metamong-usage-ring", MetamongUsageRing);
