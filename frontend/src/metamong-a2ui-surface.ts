import { LitElement, css, html, type PropertyValues } from "lit";
import "@a2ui/lit";
import { buildSurface, type Built } from "./a2ui";

/** Draws one A2UI surface payload. Errors stay inside this card. */
export class MetamongA2uiSurface extends LitElement {
  static override properties = {
    surfaceId: { attribute: false },
    payload: { attribute: false },
  };

  declare surfaceId: string;
  declare payload: unknown;

  private built: Built | undefined;

  static override styles = css`
    :host {
      display: block;
    }
    .error {
      color: #ff8a8a;
      font-size: 12px;
      margin: 0;
      white-space: pre-wrap;
    }
  `;

  override connectedCallback() {
    super.connectedCallback();
    // A card moved in the DOM was disposed on the way out; build it again.
    if (!this.built) this.requestUpdate();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.dispose();
  }

  protected override willUpdate(changed: PropertyValues<this>) {
    if (this.built && !changed.has("payload") && !changed.has("surfaceId")) return;
    this.dispose();
    this.built = buildSurface(this.surfaceId, this.payload);
  }

  override render() {
    const built = this.built;
    if (!built) return null;
    if ("error" in built) {
      return html`<p class="error" role="alert">${built.error}</p>`;
    }
    return html`<a2ui-surface .surface=${built.surface}></a2ui-surface>`;
  }

  private dispose() {
    if (this.built && "model" in this.built) this.built.model.dispose();
    this.built = undefined;
  }
}

customElements.define("metamong-a2ui-surface", MetamongA2uiSurface);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-a2ui-surface": MetamongA2uiSurface;
  }
}
