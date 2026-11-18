import { LitElement, css, html } from "lit";
import type { Surface } from "./wails";

/** One canvas card. Renders by kind; real A2UI and Vega renderers come later. */
export class MetamongSurfaceCard extends LitElement {
  static override properties = { surface: { attribute: false } };

  declare surface: Surface;

  static override styles = css`
    :host {
      display: block;
      border: 1px solid #2a2d3a;
      border-radius: 8px;
      padding: 12px;
      background: #11131c;
    }
    h2 {
      margin: 0 0 8px;
      font-size: 14px;
    }
    .kind {
      font-size: 12px;
      opacity: 0.6;
    }
  `;

  override render() {
    return html`
      <h2>${this.surface.title || this.surface.id}</h2>
      <span class="kind">${this.surface.kind}</span>
    `;
  }
}

customElements.define("metamong-surface-card", MetamongSurfaceCard);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-surface-card": MetamongSurfaceCard;
  }
}
