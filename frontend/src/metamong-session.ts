import { msg } from "@lit/localize";
import { LitElement, css, html } from "lit";
import { reopenIcon } from "./icons";
import "./metamong-canvas";
import type { WaitingForm } from "./metamong-canvas";
import "./metamong-chat";
import type { CanvasAgentRequest } from "./metamong-surface-card";
import { controls } from "./styles";
import { sendMessage, type SessionInfo, type SessionStatus } from "./wails";

export class MetamongSession extends LitElement {
  static override properties = {
    sessionId: { attribute: false },
    session: { attribute: false },
    status: { attribute: false },
    panelOpen: { attribute: false },
    waitingForms: { state: true },
  };

  declare sessionId: string;
  declare session?: SessionInfo;
  declare status: SessionStatus;
  declare panelOpen: boolean;

  declare private waitingForms: WaitingForm[];

  constructor() {
    super();
    this.sessionId = "";
    this.status = "idle";
    this.panelOpen = true;
    this.waitingForms = [];
  }

  private handleCanvasAgentRequest(e: CustomEvent<CanvasAgentRequest>): void {
    if (!this.sessionId || this.status === "exited" || this.status === "closed") return;
    e.detail.result = sendMessage(this.sessionId, e.detail.text);
  }

  private focusWaitingForm(form: WaitingForm): void {
    const canvas = this.renderRoot.querySelector("metamong-canvas") as
      (HTMLElement & { focusForm?: (f: WaitingForm) => void }) | null;
    canvas?.focusForm?.(form);
  }

  override render() {
    const exited = this.status === "exited" || this.status === "closed";

    return html`
      <div class="workspace ${this.panelOpen ? "" : "panel-closed"}">
        ${
          this.panelOpen
            ? html`
                <section class="chat-pane" aria-label=${msg("Chat")}>
                  <header class="pane-header">
                    <span class="pane-title">${this.session?.title || msg("New session")}</span>
                    <div class="pane-actions">
                      ${
                        exited
                          ? html`
                              <button
                                class="icon-btn"
                                title=${msg("Reopen session")}
                                aria-label=${msg("Reopen session")}
                                @click=${() =>
                                  this.dispatchEvent(
                                    new CustomEvent("reopen-session", {
                                      bubbles: true,
                                      composed: true,
                                    }),
                                  )}
                              >
                                ${reopenIcon}
                              </button>
                            `
                          : ""
                      }
                    </div>
                  </header>
                  <metamong-chat
                    .sessionId=${this.sessionId}
                    .session=${this.session}
                    .status=${this.status}
                  ></metamong-chat>
                </section>
              `
            : ""
        }

        <section class="canvas-pane" aria-label=${msg("Canvas")}>
          ${
            this.waitingForms.length > 0
              ? html`
                  <div class="waiting-bar">
                    <span>${msg("Waiting for form input")} (${this.waitingForms.length})</span>
                    ${this.waitingForms.map(
                      (f) => html`
                        <button @click=${() => this.focusWaitingForm(f)}>${f.title || f.id}</button>
                      `,
                    )}
                  </div>
                `
              : ""
          }
          <metamong-canvas
            .sessionId=${this.sessionId}
            .agentStatus=${this.status}
            .liveCanvasSend=${true}
            @waiting-forms=${(e: CustomEvent<WaitingForm[]>) => {
              this.waitingForms = e.detail;
            }}
            @canvas-agent-request=${this.handleCanvasAgentRequest}
          ></metamong-canvas>
        </section>
      </div>
    `;
  }

  static override styles = [
    controls,
    css`
      :host {
        display: block;
        height: 100%;
        min-height: 0;
      }
      .workspace {
        display: grid;
        grid-template-columns: minmax(320px, 420px) minmax(0, 1fr);
        height: 100%;
        min-height: 0;
      }
      .workspace.panel-closed {
        grid-template-columns: minmax(0, 1fr);
      }
      .chat-pane {
        display: flex;
        flex-direction: column;
        min-height: 0;
        border-right: 1px solid rgba(255, 255, 255, 0.08);
        background: rgba(17, 19, 24, 0.88);
      }
      .pane-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 10px 14px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        font-size: 13px;
        font-weight: 600;
      }
      .pane-title {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .pane-actions {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .icon-btn {
        background: transparent;
        border: none;
        color: inherit;
        cursor: pointer;
        padding: 4px;
        display: inline-flex;
        align-items: center;
      }
      .canvas-pane {
        display: flex;
        flex-direction: column;
        min-height: 0;
        min-width: 0;
        background: rgba(11, 12, 15, 0.92);
      }
      .waiting-bar {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 12px;
        background: rgba(37, 99, 235, 0.16);
        border-bottom: 1px solid rgba(59, 130, 246, 0.35);
        font-size: 12px;
      }
      .waiting-bar button {
        background: #2563eb;
        color: #fff;
        border: none;
        border-radius: 5px;
        padding: 3px 8px;
        font-size: 11.5px;
        cursor: pointer;
      }
      metamong-canvas {
        flex: 1;
        min-height: 0;
      }
    `,
  ];
}

customElements.define("metamong-session", MetamongSession);
