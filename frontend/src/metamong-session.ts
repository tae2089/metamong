import { LitElement, css, html } from "lit";
import "./metamong-canvas";
import "./metamong-chat";
import "./metamong-terminal";
import { isAppClosing } from "./errors";
import { controls } from "./styles";
import { reopenSession, showError, type SessionInfo } from "./wails";

type View = "terminal" | "chat";

/**
 * One session tab's content: the canvas as the main area and the agent panel
 * (conversation or terminal) on the right. The panel can be closed; its views
 * stay mounted so they keep receiving output. New and reopened sessions start
 * in the terminal view (spec §4.7).
 */
export class MetamongSession extends LitElement {
  static override properties = {
    info: { attribute: false },
    active: { type: Boolean },
    panelOpen: { type: Boolean },
    panelWidth: { type: Number },
    view: { state: true },
  };

  declare info: SessionInfo;
  /** True while this session's tab is the active tab. */
  declare active: boolean;
  /** False while the user has collapsed the agent panel. */
  declare panelOpen: boolean;
  /** The agent panel width in px; 0 uses the default width. */
  declare panelWidth: number;
  declare view: View;

  static override styles = [
    controls,
    css`
      /* Flex, not grid rows: the warning row is optional, so a fixed row list
         would put the body in an auto row when it is missing. */
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        height: 100%;
      }
      :host([hidden]) {
        display: none;
      }
      [hidden] {
        display: none !important;
      }
      .notice {
        display: flex;
        gap: 12px;
        align-items: center;
        margin: 0 8px 8px;
        padding: 6px 12px;
        border: 1px solid var(--mm-border);
        border-radius: var(--mm-radius);
        background: var(--mm-pane);
        color: var(--mm-muted);
      }
      .warning {
        padding: 8px 16px;
        background: var(--mm-warn-bg);
        color: var(--mm-warn);
        font-size: 12px;
      }
      .warning ul {
        margin: 4px 0 0;
        padding-left: 20px;
      }
      /* Canvas and panel are inset rounded panes, like an IDE tool window. */
      .body {
        flex: 1;
        display: flex;
        min-height: 0;
        padding: 0 8px 8px;
      }
      metamong-canvas,
      aside {
        border: 1px solid var(--mm-border);
        border-radius: 12px;
        background: var(--mm-pane);
      }
      metamong-canvas {
        flex: 1;
        min-width: 0;
        overflow-y: auto;
      }
      aside {
        /* The canvas keeps at least 320px whatever width is asked for. */
        width: min(var(--mm-panel-width), calc(100% - 320px));
        flex: none;
        display: flex;
        flex-direction: column;
        min-height: 0;
        overflow: hidden;
      }
      .panel-head {
        display: flex;
        align-items: center;
        gap: 8px;
        height: 36px;
        padding: 0 8px;
        border-bottom: 1px solid var(--mm-border);
      }
      [role="group"] {
        display: flex;
        align-self: stretch;
      }
      [role="group"] button {
        border-radius: 0;
        padding: 0 12px;
        color: var(--mm-muted);
        border-bottom: 2px solid transparent;
      }
      [role="group"] button:hover {
        background: transparent;
        color: var(--mm-text);
      }
      [role="group"] [aria-pressed="true"] {
        color: var(--mm-text);
        border-bottom-color: var(--mm-accent);
      }
      .spacer {
        flex: 1;
      }
      /* The gap between the panes is the drag handle; a line shows on hover. */
      .edge {
        flex: none;
        width: 8px;
        cursor: col-resize;
        display: grid;
        place-items: center;
      }
      .edge::after {
        content: "";
        width: 2px;
        height: 32px;
        border-radius: 1px;
        background: var(--mm-border-strong);
        transition: background 0.15s;
      }
      .edge:hover::after,
      .edge:focus-visible::after,
      .edge.dragging::after {
        height: 100%;
        background: var(--mm-accent);
      }
      .edge:focus-visible {
        outline: none;
      }
      .views {
        flex: 1;
        min-height: 0;
      }
    `,
  ];

  constructor() {
    super();
    this.active = false;
    this.panelOpen = true;
    this.panelWidth = 0;
    this.view = "terminal";
  }

  private async reopen() {
    try {
      await reopenSession(this.info.session_id);
      this.view = "terminal";
    } catch (err) {
      if (isAppClosing(err)) return;
      const message = err instanceof Error ? err.message : String(err);
      await showError("세션을 다시 열 수 없습니다", message);
    }
  }

  override render() {
    const id = this.info.session_id;
    return html`
      ${this.renderWarnings()}
      ${
        this.info.status === "exited"
          ? html`<div class="notice" role="status">
              <span>세션이 종료되었습니다.</span>
              <button type="button" class="outline" @click=${this.reopen}>다시 열기</button>
            </div>`
          : null
      }
      <div class="body">
        <metamong-canvas .sessionId=${id}></metamong-canvas>
        <div
          class="edge"
          role="separator"
          aria-orientation="vertical"
          aria-label="패널 크기"
          tabindex="0"
          ?hidden=${!this.panelOpen}
          @keydown=${this.onEdgeKeydown}
          @pointerdown=${this.onEdgePointerdown}
        ></div>
        <aside
          aria-label="에이전트 패널"
          ?hidden=${!this.panelOpen}
          style=${this.panelWidth > 0 ? `--mm-panel-width: ${this.panelWidth}px` : ""}
        >
          <div class="panel-head">
            <div role="group" aria-label="보기">
              ${this.renderViewButton("chat", "대화")}
              ${this.renderViewButton("terminal", "터미널")}
            </div>
          </div>
          <div class="views">
            <metamong-terminal
              .sessionId=${id}
              .active=${this.active && this.panelOpen && this.view === "terminal"}
              ?hidden=${this.view !== "terminal"}
            ></metamong-terminal>
            <metamong-chat
              .sessionId=${id}
              .status=${this.info.status}
              ?hidden=${this.view !== "chat"}
              @show-terminal=${() => (this.view = "terminal")}
            ></metamong-chat>
          </div>
        </aside>
      </div>
    `;
  }

  /** Asks the owner to set the panel width; the app clamps and stores it. */
  private resize(width: number) {
    this.dispatchEvent(new CustomEvent("panel-resize", { detail: Math.round(width) }));
  }

  /** The width the panel has on screen, or the requested one before layout. */
  private currentWidth(): number {
    const shown = this.shadowRoot?.querySelector("aside")?.getBoundingClientRect().width ?? 0;
    return shown > 0 ? shown : this.panelWidth;
  }

  private onEdgeKeydown(e: KeyboardEvent) {
    const step = e.key === "ArrowLeft" ? 16 : e.key === "ArrowRight" ? -16 : 0;
    if (step === 0) return;
    e.preventDefault();
    this.resize(this.currentWidth() + step);
  }

  private onEdgePointerdown(e: PointerEvent) {
    if (e.button !== 0) return;
    const edge = e.currentTarget as HTMLElement;
    const body = this.shadowRoot?.querySelector<HTMLElement>(".body");
    if (!body) return;
    e.preventDefault();
    edge.setPointerCapture(e.pointerId);
    edge.classList.add("dragging");
    const move = (m: PointerEvent) => {
      const box = body.getBoundingClientRect();
      // The canvas keeps at least 320px.
      this.resize(Math.min(box.right - m.clientX, box.width - 320));
    };
    const end = () => {
      edge.classList.remove("dragging");
      edge.removeEventListener("pointermove", move);
      edge.removeEventListener("pointerup", end);
      edge.removeEventListener("pointercancel", end);
    };
    edge.addEventListener("pointermove", move);
    edge.addEventListener("pointerup", end);
    edge.addEventListener("pointercancel", end);
  }

  private renderViewButton(view: View, label: string) {
    return html`<button
      type="button"
      aria-pressed=${this.view === view ? "true" : "false"}
      @click=${() => (this.view = view)}
    >
      ${label}
    </button>`;
  }

  private renderWarnings() {
    if (this.info.warnings.length === 0) return null;
    return html`<div class="warning" role="alert">
      작업 폴더에 설정 파일이 있습니다. Agent 동작에 영향을 줄 수 있습니다.
      <ul>
        ${this.info.warnings.map((p) => html`<li>${p}</li>`)}
      </ul>
    </div>`;
  }
}

customElements.define("metamong-session", MetamongSession);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-session": MetamongSession;
  }
}
