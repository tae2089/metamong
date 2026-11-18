import { LitElement, css, html } from "lit";
import "./metamong-canvas";
import "./metamong-chat";
import "./metamong-terminal";
import { isAppClosing } from "./errors";
import { reopenSession, showError, type SessionInfo } from "./wails";

type View = "terminal" | "chat";

/**
 * One session tab's content: terminal or conversation on the left, canvas on
 * the right. New and reopened sessions start in the terminal view (spec §4.7).
 */
export class MetamongSession extends LitElement {
  static override properties = {
    info: { attribute: false },
    active: { type: Boolean },
    view: { state: true },
  };

  declare info: SessionInfo;
  /** True while this session's tab is the active tab. */
  declare active: boolean;
  declare view: View;

  static override styles = css`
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
    .warning {
      padding: 8px 16px;
      background: #3a2f12;
      color: #ffd98a;
      font-size: 12px;
    }
    .warning ul {
      margin: 4px 0 0;
      padding-left: 20px;
    }
    .toolbar {
      display: flex;
      gap: 8px;
      align-items: center;
      padding: 6px 16px;
      border-bottom: 1px solid #2a2d3a;
    }
    .toolbar [aria-pressed="true"] {
      background: #24304d;
    }
    .body {
      flex: 1;
      display: grid;
      grid-template-columns: 1fr 1fr;
      min-height: 0;
    }
    .left {
      border-right: 1px solid #2a2d3a;
      min-height: 0;
    }
    .left > [hidden] {
      display: none;
    }
    metamong-canvas {
      overflow-y: auto;
    }
  `;

  constructor() {
    super();
    this.active = false;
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
      <div class="toolbar">
        <div role="group" aria-label="보기">
          ${this.renderViewButton("terminal", "터미널")} ${this.renderViewButton("chat", "대화")}
        </div>
        ${
          this.info.status === "exited"
            ? html`<button type="button" @click=${this.reopen}>다시 열기</button>`
            : null
        }
      </div>
      <div class="body">
        <div class="left">
          <metamong-terminal
            .sessionId=${id}
            ?active=${this.active && this.view === "terminal"}
            ?hidden=${this.view !== "terminal"}
          ></metamong-terminal>
          <metamong-chat
            .sessionId=${id}
            .status=${this.info.status}
            ?hidden=${this.view !== "chat"}
            @show-terminal=${() => (this.view = "terminal")}
          ></metamong-chat>
        </div>
        <metamong-canvas .sessionId=${id}></metamong-canvas>
      </div>
    `;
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
