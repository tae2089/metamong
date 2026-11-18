import { LitElement, css, html, type PropertyValues } from "lit";
import type { ActionPayload } from "@a2ui/web_core/v1_0";
import "@a2ui/lit";
import { buildSurface, type Built } from "./a2ui";

/** What a button action reports in the "metamong-action" event. */
export interface SurfaceAction {
  name: string;
  context: Record<string, unknown>;
}

/**
 * Draws one A2UI surface payload. Errors stay inside this card. A button
 * action fires a "metamong-action" event with its resolved context, unless
 * the surface is locked; a locked surface also takes no input.
 */
export class MetamongA2uiSurface extends LitElement {
  static override properties = {
    surfaceId: { attribute: false },
    payload: { attribute: false },
    locked: { type: Boolean },
  };

  declare surfaceId: string;
  declare payload: unknown;
  declare locked: boolean;

  private built: Built | undefined;

  constructor() {
    super();
    this.locked = false;
  }

  static override styles = css`
    :host {
      display: block;
    }
    .error {
      color: var(--mm-danger);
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
    this.built = buildSurface(this.surfaceId, this.payload, (a) => this.onAction(a));
  }

  override render() {
    const built = this.built;
    if (!built) return null;
    if ("error" in built) {
      return html`<p class="error" role="alert">${built.error}</p>`;
    }
    return html`<a2ui-surface ?inert=${this.locked} .surface=${built.surface}></a2ui-surface>`;
  }

  private onAction(action: ActionPayload) {
    if (this.locked) return;
    const detail: SurfaceAction = { name: action.name, context: action.context };
    this.dispatchEvent(new CustomEvent("metamong-action", { detail }));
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
