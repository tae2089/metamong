import { msg, str } from "@lit/localize";
import { LitElement, css, html, type PropertyValues } from "lit";
import type { ActionPayload } from "@a2ui/web_core/v1_0";
import "@a2ui/lit";
import { buildSurface, buttonEventName, type Built } from "../lib/a2ui";

/** What a button action reports in the "metamong-action" event. */
export interface SurfaceAction {
  name: string;
  context: Record<string, unknown>;
}

/**
 * Draws one A2UI surface payload. Errors stay inside this card. A button
 * action fires a "metamong-action" event with its resolved context. A locked
 * surface takes no input, but an ended form can still open a local panel.
 */
export class MetamongA2uiSurface extends LitElement {
  static override properties = {
    surfaceId: { attribute: false },
    payload: { attribute: false },
    locked: { type: Boolean },
    allowPanelOpen: { type: Boolean },
    allowFollowup: { type: Boolean },
    apiResults: { attribute: false },
    waitingForm: { type: Boolean },
    agentBlockReason: { type: String },
  };

  declare surfaceId: string;
  declare payload: unknown;
  declare locked: boolean;
  declare allowPanelOpen: boolean;
  declare allowFollowup: boolean;
  declare apiResults: ReadonlyMap<string, unknown> | undefined;
  declare waitingForm: boolean;
  declare agentBlockReason: string;

  private built: Built | undefined;
  private apiModelError = false;
  private controlsObserver = new MutationObserver(() => this.updateControls());
  private lockedControls = new Set<Element>();

  constructor() {
    super();
    this.locked = false;
    this.allowPanelOpen = false;
    this.waitingForm = false;
    this.agentBlockReason = "";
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
    a2ui-basic-button[data-action-description]::after {
      display: block;
      color: var(--mm-muted);
      font-size: 12px;
      content: attr(data-action-description);
    }
  `;

  override connectedCallback() {
    super.connectedCallback();
    // A card moved in the DOM was disposed on the way out; build it again.
    if (!this.built) this.requestUpdate();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.unlockControls();
    this.dispose();
  }

  protected override willUpdate(changed: PropertyValues<this>) {
    const rebuild = !this.built || changed.has("payload") || changed.has("surfaceId");
    if (rebuild) {
      this.dispose();
      this.built = buildSurface(this.surfaceId, this.payload, (a) => this.onAction(a));
    }
    if (this.built && "surface" in this.built && (rebuild || changed.has("apiResults"))) {
      const previous = rebuild ? undefined : changed.get("apiResults");
      const model = this.built.surface.dataModel;
      this.apiModelError = false;
      try {
        for (const operation of previous?.keys() ?? []) {
          if (!this.apiResults?.has(operation)) model.delete(`/api/results/${operation}`);
        }
        for (const [operation, result] of this.apiResults ?? []) {
          if (previous?.has(operation) && Object.is(previous.get(operation), result)) continue;
          model.set(`/api/results/${operation}`, result, true);
        }
      } catch {
        this.apiModelError = true;
      }
    }
  }

  protected override updated() {
    this.unlockControls();
    if (!this.isConnected) return;
    const surface = this.renderRoot.querySelector("a2ui-surface");
    if (!surface) return;
    this.controlsObserver.observe(surface, { childList: true, subtree: true });
    this.updateControls();
  }

  private updateControls() {
    for (const button of this.renderRoot.querySelectorAll("a2ui-basic-button button")) {
      const name = buttonEventName(button);
      let description: string | undefined;
      if (name !== undefined && (!this.locked || this.allowedWhenLocked(name))) {
        if (name === "open") description = msg("Open saved panel");
        else if (name === "metamong_api") description = msg("Call registered API");
        else if (name === "metamong_agent" || !this.waitingForm) {
          description = this.agentBlockReason
            ? msg(str`Agent request draft · ${this.agentBlockReason}`)
            : msg("Agent request draft");
        }
      }
      const host = button.closest("a2ui-basic-button");
      if (description) {
        host?.setAttribute("data-action-description", description);
        button.setAttribute("aria-description", description);
      } else {
        host?.removeAttribute("data-action-description");
        button.removeAttribute("aria-description");
      }
    }
    if (this.locked && this.allowPanelOpen) this.lockControls();
  }

  private lockControls() {
    for (const control of this.lockedControls) {
      if (!this.renderRoot.contains(control)) this.lockedControls.delete(control);
    }
    for (const control of this.renderRoot.querySelectorAll(
      "button, input, select, textarea, a[href], summary, [contenteditable], [tabindex]",
    )) {
      if (this.allowedWhenLocked(buttonEventName(control)) || control.hasAttribute("inert"))
        continue;
      control.setAttribute("inert", "");
      this.lockedControls.add(control);
    }
  }

  private unlockControls() {
    this.controlsObserver.disconnect();
    for (const control of this.lockedControls) control.removeAttribute("inert");
    this.lockedControls.clear();
  }

  override render() {
    const built = this.built;
    if (!built) return null;
    if ("error" in built) {
      return html`<p class="error" role="alert">${built.error}</p>`;
    }
    return html`
      <a2ui-surface
        ?inert=${this.locked && !this.allowPanelOpen}
        .surface=${built.surface}
        @click=${{ handleEvent: this.onClick, capture: true }}
      ></a2ui-surface>
      ${
        this.apiModelError
          ? html`<p class="error" role="alert">
              ${msg("Could not show the API result on the card.")}
            </p>`
          : null
      }
    `;
  }

  private onClick = (event: Event) => {
    if (!this.locked) return;
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    if (button && this.allowedWhenLocked(buttonEventName(button))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  private onAction(action: ActionPayload) {
    if (this.locked && !this.allowedWhenLocked(action.name)) return;
    const detail: SurfaceAction = { name: action.name, context: action.context };
    this.dispatchEvent(new CustomEvent("metamong-action", { detail }));
  }

  private allowedWhenLocked(name: string | undefined): boolean {
    return (
      (this.allowPanelOpen && name === "open") ||
      (this.allowFollowup && (name === "metamong_api" || name === "metamong_agent"))
    );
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
