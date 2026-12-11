import { msg } from "@lit/localize";
import { LitElement, css, html } from "lit";
import "../canvas/metamong-canvas";
import type { AskAboutCardDetail, WaitingForm } from "../canvas/metamong-canvas";
import "../chat/metamong-chat";
import type { CardRefChip } from "../chat/chat-composer";
import type { CanvasAgentRequest } from "../canvas/metamong-surface-card";
import { controls } from "../lib/styles";
import { sendMessage, type SessionInfo, type SessionStatus } from "../lib/wails";

const widthKey = "metamong.chatPanelWidth";
const defaultPanelWidth = 380;
const minPanelWidth = 260;
const maxPanelWidth = 860;

function clampWidth(width: number, hostWidth = 0): number {
  const max = hostWidth > 0 ? Math.min(maxPanelWidth, Math.floor(hostWidth * 0.72)) : maxPanelWidth;
  return Math.max(minPanelWidth, Math.min(Math.max(minPanelWidth, max), Math.round(width)));
}

function readPanelWidth(): number {
  try {
    const raw = Number(localStorage.getItem(widthKey));
    if (Number.isFinite(raw) && raw >= minPanelWidth) {
      return clampWidth(raw);
    }
  } catch {
    // ignore storage errors
  }
  return defaultPanelWidth;
}

export class MetamongSession extends LitElement {
  static override properties = {
    sessionId: { attribute: false },
    session: { attribute: false },
    status: { attribute: false },
    panelOpen: { attribute: false },
    enabledModels: { attribute: false },
    panelWidth: { state: true },
    resizing: { state: true },
    waitingForms: { state: true },
  };

  declare sessionId: string;
  declare session?: SessionInfo;
  declare status: SessionStatus;
  declare panelOpen: boolean;
  declare enabledModels: string[];

  declare private panelWidth: number;
  declare private resizing: boolean;
  declare private waitingForms: WaitingForm[];

  private dragStartX = 0;
  private dragStartWidth = defaultPanelWidth;
  private pendingChatActions: Array<
    (
      chat: HTMLElement & {
        attachCardRef?: (ref: CardRefChip) => void;
        insertTemplate?: (text: string) => void;
      },
    ) => void
  > = [];

  constructor() {
    super();
    this.sessionId = "";
    this.status = "idle";
    this.panelOpen = true;
    this.enabledModels = [];
    this.panelWidth = readPanelWidth();
    this.resizing = false;
    this.waitingForms = [];
  }

  private savePanelWidth(width: number): void {
    try {
      localStorage.setItem(widthKey, String(width));
    } catch {
      // ignore storage errors
    }
  }

  private handleSplitterDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture?.(e.pointerId);
    this.resizing = true;
    this.dragStartX = e.clientX;
    this.dragStartWidth = this.panelWidth;
    e.preventDefault();
  }

  private handleSplitterMove(e: PointerEvent): void {
    if (!this.resizing) return;
    // Chat pane sits on the right, so dragging left expands its width.
    const delta = this.dragStartX - e.clientX;
    const hostWidth = this.getBoundingClientRect().width;
    this.panelWidth = clampWidth(this.dragStartWidth + delta, hostWidth);
  }

  private handleSplitterUp(e: PointerEvent): void {
    if (!this.resizing) return;
    const target = e.currentTarget as HTMLElement;
    if (target.hasPointerCapture?.(e.pointerId)) {
      target.releasePointerCapture(e.pointerId);
    }
    this.resizing = false;
    this.savePanelWidth(this.panelWidth);
  }

  private handleSplitterKeyDown(e: KeyboardEvent): void {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const step = e.shiftKey ? 40 : 16;
    const delta = e.key === "ArrowLeft" ? step : -step;
    const hostWidth = this.getBoundingClientRect().width;
    this.panelWidth = clampWidth(this.panelWidth + delta, hostWidth);
    this.savePanelWidth(this.panelWidth);
  }

  private handleSplitterDoubleClick(): void {
    this.panelWidth = defaultPanelWidth;
    this.savePanelWidth(this.panelWidth);
  }

  private handleCanvasAgentRequest(e: CustomEvent<CanvasAgentRequest>): void {
    if (!this.sessionId || this.status === "closed") return;
    e.detail.result = sendMessage(this.sessionId, e.detail.text);
  }

  public focusChat(): void {
    const chat = this.renderRoot.querySelector("metamong-chat") as
      (HTMLElement & { focusInput?: () => void }) | null;
    chat?.focusInput?.();
  }

  public toggleCanvasLock(): void {
    const canvas = this.renderRoot.querySelector("metamong-canvas") as
      (HTMLElement & { toggleLayoutLock?: () => void }) | null;
    canvas?.toggleLayoutLock?.();
  }

  public listCanvasCards(): Array<{ id: string; title: string; kind: string; page: string }> {
    const canvas = this.renderRoot.querySelector("metamong-canvas") as
      | (HTMLElement & {
          listCardsForPalette?: () => Array<{
            id: string;
            title: string;
            kind: string;
            page: string;
          }>;
        })
      | null;
    return canvas?.listCardsForPalette?.() ?? [];
  }

  public jumpToCanvasCard(id: string): void {
    const canvas = this.renderRoot.querySelector("metamong-canvas") as
      (HTMLElement & { jumpToCard?: (cardId: string) => Promise<void> }) | null;
    void canvas?.jumpToCard?.(id);
  }

  public reloadCanvasLayouts(): void {
    const canvas = this.renderRoot.querySelector("metamong-canvas") as
      (HTMLElement & { reloadLayouts?: () => void }) | null;
    canvas?.reloadLayouts?.();
  }

  protected override updated(): void {
    if (this.panelOpen && this.pendingChatActions.length > 0) {
      const chat = this.renderRoot.querySelector("metamong-chat") as
        | (HTMLElement & {
            attachCardRef?: (ref: CardRefChip) => void;
            insertTemplate?: (text: string) => void;
          })
        | null;
      if (chat) {
        const actions = this.pendingChatActions.splice(0);
        for (const fn of actions) fn(chat);
      }
    }
  }

  private ensureChatOpen(
    thenRun: (
      chat: HTMLElement & {
        attachCardRef?: (ref: CardRefChip) => void;
        insertTemplate?: (text: string) => void;
      },
    ) => void,
  ): void {
    const chat = this.panelOpen
      ? (this.renderRoot.querySelector("metamong-chat") as
          | (HTMLElement & {
              attachCardRef?: (ref: CardRefChip) => void;
              insertTemplate?: (text: string) => void;
            })
          | null)
      : null;
    if (chat) {
      thenRun(chat);
      return;
    }
    this.pendingChatActions.push(thenRun);
    if (!this.panelOpen) {
      this.dispatchEvent(new CustomEvent("open-chat-panel", { bubbles: true, composed: true }));
    }
  }

  private handleAskAboutCard(e: CustomEvent<AskAboutCardDetail>): void {
    const { surface, displayTitle, reference } = e.detail;
    this.ensureChatOpen((chat) => {
      chat.attachCardRef?.({ id: surface.id, title: displayTitle, reference });
    });
  }

  private handleApplyTemplate(e: CustomEvent<string>): void {
    const promptText = e.detail;
    this.ensureChatOpen((chat) => {
      chat.insertTemplate?.(promptText);
    });
  }

  private focusWaitingForm(form: WaitingForm): void {
    const canvas = this.renderRoot.querySelector("metamong-canvas") as
      (HTMLElement & { focusForm?: (f: WaitingForm) => void }) | null;
    canvas?.focusForm?.(form);
  }

  override render() {
    const gridStyle = this.panelOpen
      ? `grid-template-columns: minmax(0, 1fr) 6px ${this.panelWidth}px;`
      : `grid-template-columns: minmax(0, 1fr);`;

    return html`
      <div
        class="workspace ${this.panelOpen ? "" : "panel-closed"} ${this.resizing ? "resizing" : ""}"
        style=${gridStyle}
      >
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
            .sessionStatus=${this.status}
            @waiting-forms=${(e: CustomEvent<WaitingForm[]>) => {
              this.waitingForms = e.detail;
            }}
            @canvas-agent-request=${this.handleCanvasAgentRequest}
            @ask-about-card=${this.handleAskAboutCard}
            @apply-dashboard-template=${this.handleApplyTemplate}
          ></metamong-canvas>
        </section>

        ${
          this.panelOpen
            ? html`
                <div
                  class="splitter"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label=${msg("Resize chat panel")}
                  aria-valuemin=${minPanelWidth}
                  aria-valuemax=${maxPanelWidth}
                  aria-valuenow=${this.panelWidth}
                  tabindex="0"
                  @pointerdown=${this.handleSplitterDown}
                  @pointermove=${this.handleSplitterMove}
                  @pointerup=${this.handleSplitterUp}
                  @pointercancel=${this.handleSplitterUp}
                  @keydown=${this.handleSplitterKeyDown}
                  @dblclick=${this.handleSplitterDoubleClick}
                ></div>
                <section class="chat-pane" aria-label=${msg("Chat")}>
                  <header class="pane-header">
                    <span class="pane-title">${this.session?.title || msg("New session")}</span>
                  </header>
                  <metamong-chat
                    .sessionId=${this.sessionId}
                    .session=${this.session}
                    .status=${this.status}
                    .enabledModels=${this.enabledModels}
                  ></metamong-chat>
                </section>
              `
            : ""
        }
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
        height: 100%;
        min-height: 0;
      }
      .workspace.resizing {
        user-select: none;
        cursor: col-resize;
      }
      .workspace.resizing metamong-canvas {
        pointer-events: none;
      }
      .chat-pane {
        display: flex;
        flex-direction: column;
        min-height: 0;
        min-width: 0;
        background: rgba(17, 19, 24, 0.88);
      }
      .splitter {
        position: relative;
        cursor: col-resize;
        background: rgba(255, 255, 255, 0.06);
        transition: background 120ms ease;
      }
      .splitter::after {
        content: "";
        position: absolute;
        top: 50%;
        left: 2px;
        width: 2px;
        height: 28px;
        transform: translateY(-50%);
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.22);
      }
      .splitter:hover,
      .splitter:focus-visible,
      .workspace.resizing .splitter {
        background: rgba(59, 130, 246, 0.45);
        outline: none;
      }
      .splitter:hover::after,
      .workspace.resizing .splitter::after {
        background: #93c5fd;
      }
      .pane-header {
        height: 44px;
        box-sizing: border-box;
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0 14px;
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
