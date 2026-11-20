import { LitElement, css, html, type PropertyValues } from "lit";
import "./metamong-a2ui-surface";
import type { SurfaceAction } from "./metamong-a2ui-surface";
import "./metamong-vega-chart";
import {
  cancelForm,
  copyCanvasRequest,
  onFormRejected,
  submitForm,
  type InputEnd,
  type SessionStatus,
  type Surface,
} from "./wails";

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

export interface CardAPIAction {
  operation: string;
  arguments: Record<string, unknown>;
}

export interface CanvasAgentRequest {
  text: string;
  result?: Promise<void>;
}

export interface CardAPIState {
  pending: boolean;
  error: string;
  results: ReadonlyMap<string, unknown>;
  lastSuccess?: Date;
  retry?: CardAPIAction;
}

/** Shared by all views of one form revision. */
export class FormSendState extends EventTarget {
  sending = false;
  error = "";

  set(sending: boolean, error = "") {
    this.sending = sending;
    this.error = error;
    this.dispatchEvent(new Event("change"));
  }
}

const blockedAgentRequest = Symbol("blocked Agent request");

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
    formSendState: { attribute: false },
    actionError: { state: true },
    sessionStatus: { attribute: false },
    apiState: { attribute: false },
    agentDraft: { state: true },
    agentRequestSent: { state: true },
    agentRequestPending: { state: true },
    copied: { state: true },
  };

  /** The session that owns the surface; form events carry it. */
  declare sessionId: string;
  declare surface: Surface;
  /** The card can be dragged and resized on the canvas grid (spec §4.9). */
  declare movable: boolean;
  declare formSendState: FormSendState | undefined;
  declare actionError: string | typeof blockedAgentRequest;
  declare sessionStatus: SessionStatus | undefined;
  declare apiState: CardAPIState | undefined;
  declare agentDraft: string;
  declare agentRequestSent: boolean;
  declare agentRequestPending: boolean;
  declare copied: boolean;
  private localSendState = new FormSendState();
  private observedSendState?: FormSendState;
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
    this.actionError = "";
    this.agentDraft = "";
    this.agentRequestSent = false;
    this.agentRequestPending = false;
    this.copied = false;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.observeSendState();
    this.unsubscribeRejected = onFormRejected((sessionId, surfaceId, revision) => {
      if (sessionId !== this.sessionId || surfaceId !== this.surface.id) return;
      if (revision !== this.surface.revision || this.surface.input !== "waiting") return;
      if (this.sendState.sending) {
        this.sendState.set(false, "폼이 받아들여지지 않았습니다. 다시 보내 주세요.");
      }
    });
  }

  override disconnectedCallback() {
    this.observedSendState?.removeEventListener("change", this.onSendStateChanged);
    this.observedSendState = undefined;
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
    if (
      old !== undefined &&
      (old.id !== this.surface.id || old.revision !== this.surface.revision)
    ) {
      this.localSendState = new FormSendState();
      this.actionError = "";
      this.agentDraft = "";
      this.agentRequestSent = false;
      this.agentRequestPending = false;
    }
    if (changed.has("sessionStatus")) {
      if (this.agentBlocked()) this.agentDraft = "";
      else if (this.actionError === blockedAgentRequest) this.actionError = "";
    }
    this.observeSendState();
  }

  private get sendState(): FormSendState {
    return this.formSendState ?? this.localSendState;
  }

  private onSendStateChanged = () => this.requestUpdate();

  private observeSendState() {
    if (!this.isConnected || this.observedSendState === this.sendState) return;
    this.observedSendState?.removeEventListener("change", this.onSendStateChanged);
    this.observedSendState = this.sendState;
    this.sendState.addEventListener("change", this.onSendStateChanged);
  }

  override render() {
    const actionError =
      this.actionError === blockedAgentRequest ? this.agentBlocked() : this.actionError;
    const error = actionError || this.sendState.error || this.apiState?.error;
    return html`
      <header @pointerdown=${this.onGrabTitle}>
        <h2>${this.surface.title || this.surface.id}</h2>
        ${this.renderInputControls()}
        <slot name="header-actions"></slot>
      </header>
      <div class="body">
        ${this.renderBody()}
        ${this.agentRequestSent ? html`<p role="status">Claude가 요청을 받았습니다.</p>` : null}
        ${this.agentRequestPending ? html`<p role="status">Claude 요청 수신 확인 중…</p>` : null}
        ${this.apiState?.pending ? html`<p role="status">API 조회 중…</p>` : null}
        ${
          this.apiState?.lastSuccess
            ? html`<p class="input-status">
                마지막 조회 성공
                <time datetime=${this.apiState.lastSuccess.toISOString()}
                  >${this.apiState.lastSuccess.toLocaleTimeString()}</time
                >
              </p>`
            : null
        }
        ${
          this.apiState?.retry
            ? html`<button type="button" @click=${this.retryAPI}>API 조회 재시도</button>`
            : null
        }
        ${this.renderAgentDraft()}
        ${error ? html`<p class="error" role="alert">${error}</p>` : null}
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
    return html`<button class="cancel" ?disabled=${this.sendState.sending} @click=${this.onCancel}>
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
      .allowPanelOpen=${true}
      .allowFollowup=${this.surface.input === "submitted"}
      .waitingForm=${this.surface.input === "waiting"}
      .agentBlockReason=${this.agentRequestPending ? "Claude 요청 수신 확인 중" : this.agentBlocked()}
      .apiResults=${this.apiState?.results}
      @metamong-action=${this.onAction}
    ></metamong-a2ui-surface>`;
  }

  /** A form is open only while waiting and not already sent. */
  private isLocked(): boolean {
    const input = this.surface.input;
    return input !== undefined && (input !== "waiting" || this.sendState.sending);
  }

  private agentBlocked(): string {
    switch (this.sessionStatus) {
      case "working":
        return "Agent가 작업 중입니다";
      case "blocked":
        return "Agent가 확인을 기다리는 중입니다";
      case "idle":
      case "done":
        return "";
      default:
        return "실행 중인 세션이 아닙니다";
    }
  }

  private renderAgentDraft() {
    if (!this.agentDraft) return null;
    return html`
      <p>터미널의 일반 입력창에서 요청을 붙여 넣고 직접 보내세요.</p>
      <textarea aria-label="Agent 요청 초안" readonly .value=${this.agentDraft}></textarea>
      <button type="button" @click=${this.copyAgentDraft}>Agent 요청 복사</button>
      ${this.copied ? html`<span role="status">복사했습니다.</span>` : null}
    `;
  }

  private copyAgentDraft = async () => {
    const draft = this.agentDraft;
    if (!draft || this.agentBlocked()) return;
    try {
      await copyCanvasRequest(draft);
      if (this.agentDraft === draft) {
        this.copied = true;
        this.dispatchEvent(new Event("agent-draft-copied"));
      }
    } catch {
      if (this.agentDraft === draft) this.actionError = "클립보드에 복사하지 못했습니다.";
    }
  };

  private retryAPI = () => {
    const retry = this.apiState?.retry;
    if (retry) this.dispatchEvent(new CustomEvent<CardAPIAction>("canvas-api", { detail: retry }));
  };

  private prepareAgentDraft(action: SurfaceAction) {
    if (this.agentRequestPending) return;
    this.agentRequestSent = false;
    this.actionError = this.agentBlocked() ? blockedAgentRequest : "";
    this.agentDraft = "";
    this.copied = false;
    if (this.actionError) return;
    const text = `[canvas] ${JSON.stringify({
      surface_id: this.surface.id,
      action: action.name,
      context: action.context,
    })}`;
    if (new TextEncoder().encode(text).length > 64 * 1024) {
      this.actionError = "Agent 요청이 64KiB를 초과했습니다.";
      return;
    }
    const request: CanvasAgentRequest = { text };
    this.dispatchEvent(
      new CustomEvent("canvas-agent-request", {
        detail: request,
        bubbles: true,
        composed: true,
      }),
    );
    if (!request.result) {
      this.agentDraft = text;
      return;
    }
    const { id, revision } = this.surface;
    const isCurrent = () => this.surface.id === id && this.surface.revision === revision;
    this.agentRequestPending = true;
    void request.result.then(
      () => {
        if (!isCurrent()) return;
        this.agentRequestPending = false;
        this.agentRequestSent = true;
      },
      (error: unknown) => {
        if (!isCurrent()) return;
        this.agentRequestPending = false;
        if (!this.agentBlocked()) this.agentDraft = text;
        this.actionError =
          error instanceof Error ? error.message : "Agent 요청 전송에 실패했습니다.";
      },
    );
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
    if (e.detail.name === "open") {
      // Opening a panel changes no form value or state (spec §4.11).
      const target = e.detail.context.surface_id;
      if (typeof target !== "string" || target === "") {
        this.actionError = "열 화면의 surface_id가 필요합니다.";
        return;
      }
      this.actionError = "";
      this.dispatchEvent(new CustomEvent<string>("panel-open", { detail: target }));
      return;
    }
    const explicitFollowup = e.detail.name === "metamong_api" || e.detail.name === "metamong_agent";
    if (this.isLocked() && !(this.surface.input === "submitted" && explicitFollowup)) return;
    if (e.detail.name === "metamong_api") {
      const { operation, arguments: args } = e.detail.context;
      if (
        typeof operation !== "string" ||
        !operation ||
        !args ||
        typeof args !== "object" ||
        Array.isArray(args)
      ) {
        this.actionError = "API 작업 이름과 인자 객체가 필요합니다.";
        return;
      }
      this.actionError = "";
      this.dispatchEvent(
        new CustomEvent<CardAPIAction>("canvas-api", {
          detail: { operation, arguments: args as Record<string, unknown> },
        }),
      );
      return;
    }
    if (e.detail.name === "metamong_agent") {
      const { action, arguments: args } = e.detail.context;
      if (
        typeof action !== "string" ||
        !action ||
        !args ||
        typeof args !== "object" ||
        Array.isArray(args)
      ) {
        this.actionError = "Agent 동작 이름과 인자 객체가 필요합니다.";
        return;
      }
      this.prepareAgentDraft({ name: action, context: args as Record<string, unknown> });
      return;
    }
    if (this.surface.input !== "waiting") {
      this.prepareAgentDraft(e.detail);
      return;
    }
    const { id, revision } = this.surface;
    void this.send(() => submitForm(this.sessionId, id, revision, e.detail.context));
  };

  private onCancel = () => {
    if (this.isLocked() || this.surface.input !== "waiting") return;
    const { id, revision } = this.surface;
    void this.send(() => cancelForm(this.sessionId, id, revision));
  };

  private async send(emit: () => Promise<void>) {
    const state = this.sendState;
    this.actionError = "";
    state.set(true);
    try {
      await emit();
    } catch (err) {
      state.set(
        false,
        `폼을 보내지 못했습니다: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

customElements.define("metamong-surface-card", MetamongSurfaceCard);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-surface-card": MetamongSurfaceCard;
  }
}
