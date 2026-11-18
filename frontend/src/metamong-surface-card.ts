import { LitElement, css, html } from "lit";
import "./metamong-a2ui-surface";
import "./metamong-vega-chart";
import type { Surface } from "./wails";

/** One canvas card. Renders the payload by kind. */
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
    return html`<metamong-a2ui-surface
      .surfaceId=${this.surface.id}
      .payload=${this.surface.payload}
    ></metamong-a2ui-surface>`;
  }
}

customElements.define("metamong-surface-card", MetamongSurfaceCard);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-surface-card": MetamongSurfaceCard;
  }
}
