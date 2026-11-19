import { LitElement, css, html, type PropertyValues } from "lit";
import "./metamong-a2ui-surface";
import type { SurfaceAction } from "./metamong-a2ui-surface";
import "./metamong-vega-chart";
import { cancelForm, onFormRejected, submitForm, type InputEnd, type Surface } from "./wails";

const ENDED_LABEL: Record<InputEnd, string> = {
  submitted: "제출됨",
  cancelled: "취소됨",
  timeout: "시간 초과",
};

/** What a press on a card starts: moving it by the title or resizing it by the corner. */
export type GrabMode = "move" | "resize";

/** Detail of the card-grab event: the mode, the pointer and its position in px. */
export interface CardGrab {
  mode: GrabMode;
  pointerId: number;
  x: number;
  y: number;
}

/**
 * One canvas card. Renders the payload by kind. A request_input form takes
 * input only while its input state is waiting (spec §5.2): a button action
 * sends form:submit, the cancel button sends form:cancel, and an ended form
 * is read-only with its result shown. A form:rejected for the form being
 * sent unlocks it again. A press on the title (not its buttons) or on the
 * corner handle raises card-grab so the canvas can move or resize the card.
 */
export class MetamongSurfaceCard extends LitElement {
  static override properties = {
    sessionId: { attribute: false },
    surface: { attribute: false },
    movable: { attribute: false },
    sending: { state: true },
    sendError: { state: true },
  };

  /** The session that owns the surface; form events carry it. */
  declare sessionId: string;
  declare surface: Surface;
  /** The card can be dragged and resized on the canvas grid (spec §4.9). */
  declare movable: boolean;
  /** A submit or cancel of the current revision is on its way. */
  declare sending: boolean;
  declare sendError: string;
  private unsubscribeRejected?: () => void;

  static override styles = css`
    :host {
      position: relative;
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      overflow: hidden;
      border: 1px solid var(--mm-border);
      border-radius: var(--mm-radius);
      padding: 14px 16px;
      background: var(--mm-surface);
    }
    header {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 0 0 8px;
    }
    :host([movable]) header {
      cursor: grab;
      user-select: none;
      touch-action: none;
    }
    /* The box size comes from the grid; content larger than it scrolls. */
    .body {
      flex: 1;
      min-height: 0;
      overflow: auto;
    }
    .resize {
      position: absolute;
      right: 0;
      bottom: 0;
      width: 14px;
      height: 14px;
      cursor: nwse-resize;
      touch-action: none;
      background: linear-gradient(135deg, transparent 50%, var(--mm-border) 50%);
    }
    h2 {
      margin: 0;
      font-size: 14px;
      flex: 1;
    }
    .input-status {
      font-size: 12px;
      color: var(--mm-muted);
    }
    .error {
      color: var(--mm-danger);
      font-size: 12px;
      margin: 8px 0 0;
    }
  `;

  constructor() {
    super();
    this.sessionId = "";
    this.movable = true;
    this.sending = false;
    this.sendError = "";
  }

  override connectedCallback() {
    super.connectedCallback();
    this.unsubscribeRejected = onFormRejected((sessionId, surfaceId, revision) => {
      if (sessionId !== this.sessionId || surfaceId !== this.surface.id) return;
      if (revision !== this.surface.revision || this.surface.input !== "waiting") return;
      if (!this.sending) return;
      this.sending = false;
      this.sendError = "폼이 받아들여지지 않았습니다. 다시 보내 주세요.";
    });
  }

  override disconnectedCallback() {
    this.unsubscribeRejected?.();
    this.unsubscribeRejected = undefined;
    super.disconnectedCallback();
  }

  protected override updated() {
    this.toggleAttribute("movable", this.movable);
  }

  protected override willUpdate(changed: PropertyValues<this>) {
    // A new revision is a new request; the old one's send state does not apply.
    const old = changed.get("surface");
    if (old !== undefined && old.revision !== this.surface.revision) {
      this.sending = false;
      this.sendError = "";
    }
  }

  override render() {
    return html`
      <header @pointerdown=${this.onGrabTitle}>
        <h2>${this.surface.title || this.surface.id}</h2>
        ${this.renderInputControls()}
      </header>
      <div class="body">
        ${this.renderBody()}
        ${this.sendError ? html`<p class="error" role="alert">${this.sendError}</p>` : null}
      </div>
      ${
        this.movable
          ? html`<div
              class="resize"
              aria-label="카드 크기"
              title="카드 크기"
              @pointerdown=${this.onGrabCorner}
            ></div>`
          : null
      }
    `;
  }

  private renderInputControls() {
    const input = this.surface.input;
    if (input === undefined) return null;
    if (input !== "waiting") {
      return html`<span class="input-status">${ENDED_LABEL[input]}</span>`;
    }
    return html`<button class="cancel" ?disabled=${this.sending} @click=${this.onCancel}>
      취소
    </button>`;
  }

  private renderBody() {
    if (this.surface.kind === "vega-lite") {
      return html`<metamong-vega-chart .spec=${this.surface.payload}></metamong-vega-chart>`;
    }
    return html`<metamong-a2ui-surface
      .surfaceId=${this.surface.id}
      .payload=${this.surface.payload}
      .locked=${this.isLocked()}
      @metamong-action=${this.onAction}
    ></metamong-a2ui-surface>`;
  }

  /** A form is open only while waiting and not already sent. */
  private isLocked(): boolean {
    const input = this.surface.input;
    return input !== undefined && (input !== "waiting" || this.sending);
  }

  private onGrabTitle = (e: PointerEvent) => {
    // A press on a title button is a click, not a drag.
    const onButton = e.composedPath().some((t) => t instanceof HTMLButtonElement);
    if (!onButton) this.grab(e, "move");
  };

  private onGrabCorner = (e: PointerEvent) => {
    this.grab(e, "resize");
  };

  /** Asks the canvas to start moving or resizing this card. */
  private grab(e: PointerEvent, mode: GrabMode) {
    if (!this.movable || e.button !== 0) return;
    e.preventDefault();
    this.dispatchEvent(
      new CustomEvent<CardGrab>("card-grab", {
        detail: { mode, pointerId: e.pointerId, x: e.clientX, y: e.clientY },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private onAction = (e: CustomEvent<SurfaceAction>) => {
    if (this.surface.input !== "waiting" || this.sending) return;
    const { id, revision } = this.surface;
    void this.send(() => submitForm(this.sessionId, id, revision, e.detail.context));
  };

  private onCancel = () => {
    if (this.surface.input !== "waiting" || this.sending) return;
    const { id, revision } = this.surface;
    void this.send(() => cancelForm(this.sessionId, id, revision));
  };

  private async send(emit: () => Promise<void>) {
    const revision = this.surface.revision;
    this.sending = true;
    this.sendError = "";
    try {
      await emit();
    } catch (err) {
      // A newer revision already reset the send state.
      if (this.surface.revision !== revision) return;
      this.sending = false;
      this.sendError = `폼을 보내지 못했습니다: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
}

customElements.define("metamong-surface-card", MetamongSurfaceCard);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-surface-card": MetamongSurfaceCard;
  }
}
