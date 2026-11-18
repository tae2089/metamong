import { LitElement, css, html } from "lit";
import "./metamong-vega-chart";
import type { Surface } from "./wails";

/** One canvas card. Renders by kind; the A2UI renderer comes later. */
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
    .pending {
      font-size: 12px;
      opacity: 0.6;
      margin: 0;
    }
  `;

  override render() {
    return html`
      <h2>${this.surface.title || this.surface.id}</h2>
      ${this.renderBody()}
    `;
  }

  private renderBody() {
    if (this.surface.kind === "vega-lite") {
      return html`<metamong-vega-chart .spec=${this.surface.payload}></metamong-vega-chart>`;
    }
    return html`<p class="pending">A2UI 화면은 아직 그리지 않습니다</p>`;
  }
}

customElements.define("metamong-surface-card", MetamongSurfaceCard);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-surface-card": MetamongSurfaceCard;
  }
}
