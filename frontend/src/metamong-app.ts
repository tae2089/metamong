import { msg, str } from "@lit/localize";
import { LitElement, css, html } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { clearLayouts } from "./canvas-layout";
import { errorText, isAppClosing, isNotificationsUnavailable } from "./errors";
import { closeIcon, reopenIcon } from "./icons";
import "./metamong-api-settings";
import "./metamong-mods";
import type { PromoteModTarget } from "./metamong-mods";
import "./metamong-notices";
import "./metamong-session";
import {
  addNotice,
  alertFor,
  alertText,
  alertTitle,
  noticeFor,
  readNotices,
  writeNotices,
  type Notice,
} from "./notices";
import { controls } from "./styles";
import {
  closeSession,
  listSessions,
  newSession,
  notifyDesktop,
  onSessionChanged,
  reopenSession,
  showError,
  startWindowDrag,
  toggleWindowZoom,
  type SessionInfo,
  type SessionStatus,
} from "./wails";

function statusLabel(status: Exclude<SessionStatus, "closed">): string {
  switch (status) {
    case "idle":
      return msg("Idle");
    case "working":
      return msg("Working");
    case "blocked":
      return msg("Needs you");
    case "done":
      return msg("Done");
    case "exited":
      return msg("Ended");
  }
}

function sessionTitle(title: string): string {
  return title || msg("New session");
}

const panelKey = "metamong.agentPanel";

function readPanelOpen(): boolean {
  try {
    return localStorage.getItem(panelKey) !== "closed";
  } catch {
    return true;
  }
}

export class MetamongApp extends LitElement {
  static override properties = {
    sessions: { state: true },
    activeId: { state: true },
    starting: { state: true },
    panelOpen: { state: true },
    showAPISettings: { state: true },
    showMods: { state: true },
    promoteTarget: { state: true },
    showNotices: { state: true },
    notices: { state: true },
  };

  declare private sessions: SessionInfo[];
  declare private activeId: string;
  declare private starting: boolean;
  declare private panelOpen: boolean;
  declare private showAPISettings: boolean;
  declare private showMods: boolean;
  declare private promoteTarget?: PromoteModTarget;
  declare private showNotices: boolean;
  declare private notices: Notice[];
  private offSession?: () => void;

  constructor() {
    super();
    this.sessions = [];
    this.activeId = "";
    this.starting = false;
    this.panelOpen = readPanelOpen();
    this.showAPISettings = false;
    this.showMods = false;
    this.showNotices = false;
    this.notices = readNotices();
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.offSession = onSessionChanged((next) => this.applySessionChange(next));
    void this.loadSessions();
  }

  override disconnectedCallback(): void {
    this.offSession?.();
    super.disconnectedCallback();
  }

  private async loadSessions(): Promise<void> {
    try {
      const list = await listSessions();
      this.sessions = list;
      if (!this.activeId && list.length > 0) {
        this.activeId = list[0].session_id;
      }
    } catch (err) {
      if (!isAppClosing(err)) {
        await showError(msg("Could not load sessions"), errorText(err));
      }
    }
  }

  private applySessionChange(next: SessionInfo): void {
    const prev = this.sessions.find((s) => s.session_id === next.session_id);
    if (next.status === "closed") {
      clearLayouts(next.session_id);
      this.sessions = this.sessions.filter((s) => s.session_id !== next.session_id);
      if (this.activeId === next.session_id) {
        this.activeId = this.sessions[0]?.session_id ?? "";
      }
      return;
    }

    const idx = this.sessions.findIndex((s) => s.session_id === next.session_id);
    if (idx >= 0) {
      const updated = [...this.sessions];
      updated[idx] = next;
      this.sessions = updated;
    } else {
      this.sessions = [...this.sessions, next];
      if (!this.activeId) {
        this.activeId = next.session_id;
      }
    }

    const notice = noticeFor(prev, next);
    if (notice) {
      this.notices = addNotice(this.notices, notice);
      writeNotices(this.notices);
    }

    if (document.hidden) {
      const kind = alertFor(prev, next);
      if (kind) {
        void notifyDesktop(alertTitle(next.title), alertText(kind)).catch((err) => {
          if (!isNotificationsUnavailable(err)) {
            // ignore non-critical notification failures
          }
        });
      }
    }
  }

  private async handleNewSession(): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    try {
      const id = await newSession();
      this.activeId = id;
    } catch (err) {
      if (!isAppClosing(err)) {
        await showError(msg("Could not start session"), errorText(err));
      }
    } finally {
      this.starting = false;
    }
  }

  private async handleReopen(sessionId: string): Promise<void> {
    try {
      await reopenSession(sessionId);
    } catch (err) {
      if (!isAppClosing(err)) {
        await showError(msg("Could not reopen session"), errorText(err));
      }
    }
  }

  private async handleClose(sessionId: string): Promise<void> {
    try {
      await closeSession(sessionId);
    } catch (err) {
      if (!isAppClosing(err)) {
        await showError(msg("Could not close session"), errorText(err));
      }
    }
  }

  private togglePanel(): void {
    this.panelOpen = !this.panelOpen;
    try {
      localStorage.setItem(panelKey, this.panelOpen ? "open" : "closed");
    } catch {
      // ignore storage errors
    }
  }

  override render() {
    const active = this.sessions.find((s) => s.session_id === this.activeId);

    return html`
      <div class="shell">
        <header
          class="titlebar"
          @mousedown=${(e: MouseEvent) => {
            if ((e.target as HTMLElement).closest("button")) return;
            startWindowDrag();
          }}
          @dblclick=${(e: MouseEvent) => {
            if ((e.target as HTMLElement).closest("button")) return;
            toggleWindowZoom();
          }}
        >
          <div class="titlebar-left">
            <span class="brand">Metamong</span>
          </div>
          <div class="titlebar-right">
            <button class="tb-btn" @click=${this.togglePanel}>
              ${this.panelOpen ? msg("Hide chat") : msg("Show chat")}
            </button>
            <button
              class="tb-btn"
              @click=${() => {
                this.promoteTarget = undefined;
                this.showMods = !this.showMods;
              }}
            >
              ${msg("Mods")}
            </button>
            <button
              class="tb-btn"
              @click=${() => {
                this.showAPISettings = !this.showAPISettings;
              }}
            >
              ${msg("Canvas API")}
            </button>
            <button
              class="tb-btn"
              @click=${() => {
                this.showNotices = !this.showNotices;
              }}
            >
              ${msg("Notices")} ${this.notices.length > 0 ? html` (${this.notices.length})` : ""}
            </button>
          </div>
        </header>

        <div class="body">
          <aside class="sidebar" aria-label=${msg("Sessions")}>
            <button
              class="new-btn"
              ?disabled=${this.starting}
              @click=${() => void this.handleNewSession()}
            >
              + ${msg("New session")}
            </button>

            <div class="session-list" role="tablist">
              ${repeat(
                this.sessions,
                (s) => s.session_id,
                (s) => html`
                  <div
                    class="session-item ${s.session_id === this.activeId ? "active" : ""}"
                    role="tab"
                    aria-selected=${s.session_id === this.activeId ? "true" : "false"}
                    @click=${() => {
                      this.activeId = s.session_id;
                    }}
                  >
                    <span
                      class="dot dot-${s.status}"
                      title=${statusLabel(s.status as Exclude<SessionStatus, "closed">)}
                    ></span>
                    <span class="s-title">${sessionTitle(s.title)}</span>
                    ${
                      s.status === "exited"
                        ? html`
                            <button
                              class="row-btn"
                              title=${msg("Reopen session")}
                              aria-label=${msg(str`Reopen ${sessionTitle(s.title)}`)}
                              @click=${(e: Event) => {
                                e.stopPropagation();
                                void this.handleReopen(s.session_id);
                              }}
                            >
                              ${reopenIcon}
                            </button>
                          `
                        : ""
                    }
                    <button
                      class="row-btn"
                      title=${msg("Close session")}
                      aria-label=${msg(str`Close ${sessionTitle(s.title)}`)}
                      @click=${(e: Event) => {
                        e.stopPropagation();
                        void this.handleClose(s.session_id);
                      }}
                    >
                      ${closeIcon}
                    </button>
                  </div>
                `,
              )}
            </div>
          </aside>

          <main class="main">
            ${
              active
                ? html`
                    <metamong-session
                      .sessionId=${active.session_id}
                      .session=${active}
                      .status=${active.status}
                      .panelOpen=${this.panelOpen}
                      @reopen-session=${() => void this.handleReopen(active.session_id)}
                      @promote-mod=${(e: CustomEvent<PromoteModTarget>) => {
                        this.promoteTarget = e.detail;
                        this.showMods = true;
                      }}
                    ></metamong-session>
                  `
                : html`
                    <div class="welcome">
                      <h1>Metamong</h1>
                      <p>
                        ${msg("Start a Pi session to chat and render live A2UI & Vega-Lite canvases.")}
                      </p>
                      <button
                        class="start-btn"
                        ?disabled=${this.starting}
                        @click=${() => void this.handleNewSession()}
                      >
                        ${msg("New session")}
                      </button>
                    </div>
                  `
            }
          </main>
        </div>

        ${
          this.showMods
            ? html`
                <div
                  class="modal-backdrop"
                  @click=${() => {
                    this.showMods = false;
                    this.promoteTarget = undefined;
                  }}
                >
                  <div class="modal-card" @click=${(e: Event) => e.stopPropagation()}>
                    <metamong-mods
                      .sessionId=${this.activeId}
                      .promoteTarget=${this.promoteTarget}
                      @close=${() => {
                        this.showMods = false;
                        this.promoteTarget = undefined;
                      }}
                    ></metamong-mods>
                  </div>
                </div>
              `
            : ""
        }
        ${
          this.showAPISettings
            ? html`
                <div class="modal-backdrop" @click=${() => (this.showAPISettings = false)}>
                  <div class="modal-card" @click=${(e: Event) => e.stopPropagation()}>
                    <metamong-api-settings
                      @close=${() => (this.showAPISettings = false)}
                    ></metamong-api-settings>
                  </div>
                </div>
              `
            : ""
        }
        ${
          this.showNotices
            ? html`
                <div class="modal-backdrop" @click=${() => (this.showNotices = false)}>
                  <div class="modal-card" @click=${(e: Event) => e.stopPropagation()}>
                    <metamong-notices
                      .notices=${this.notices}
                      @clear=${() => {
                        this.notices = [];
                        writeNotices([]);
                      }}
                      @close=${() => (this.showNotices = false)}
                    ></metamong-notices>
                  </div>
                </div>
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
        height: 100vh;
        width: 100vw;
        color: #e8eaed;
        background: #0b0c0f;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      .shell {
        display: flex;
        flex-direction: column;
        height: 100%;
      }
      .titlebar {
        height: 38px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0 12px 0 80px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        background: rgba(15, 17, 22, 0.9);
        user-select: none;
      }
      .brand {
        font-size: 13px;
        font-weight: 600;
        letter-spacing: 0.02em;
      }
      .titlebar-right {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .tb-btn {
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.1);
        color: inherit;
        border-radius: 6px;
        padding: 3px 9px;
        font-size: 11.5px;
        cursor: pointer;
      }
      .body {
        flex: 1;
        display: grid;
        grid-template-columns: 220px minmax(0, 1fr);
        min-height: 0;
      }
      .sidebar {
        border-right: 1px solid rgba(255, 255, 255, 0.08);
        padding: 10px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        background: rgba(13, 15, 19, 0.95);
        min-height: 0;
      }
      .new-btn {
        background: #2563eb;
        color: #fff;
        border: none;
        border-radius: 8px;
        padding: 8px 10px;
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
      }
      .session-list {
        flex: 1;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .session-item {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 7px 8px;
        border-radius: 7px;
        cursor: pointer;
        font-size: 12.5px;
      }
      .session-item:hover {
        background: rgba(255, 255, 255, 0.06);
      }
      .session-item.active {
        background: rgba(37, 99, 235, 0.22);
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex-shrink: 0;
        background: #6b7280;
      }
      .dot-working {
        background: #60a5fa;
      }
      .dot-blocked {
        background: #fbbf24;
      }
      .dot-done {
        background: #34d399;
      }
      .dot-exited {
        background: #4b5563;
      }
      .s-title {
        flex: 1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .row-btn {
        background: transparent;
        border: none;
        color: #9aa0a6;
        cursor: pointer;
        padding: 2px;
        display: inline-flex;
      }
      .main {
        min-height: 0;
        min-width: 0;
        display: flex;
        flex-direction: column;
      }
      .welcome {
        margin: auto;
        text-align: center;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 10px;
      }
      .welcome h1 {
        margin: 0;
        font-size: 22px;
      }
      .welcome p {
        margin: 0;
        color: #9aa0a6;
        font-size: 13px;
      }
      .start-btn {
        background: #2563eb;
        color: #fff;
        border: none;
        border-radius: 8px;
        padding: 9px 18px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
      }
      .modal-backdrop {
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.55);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 100;
      }
      .modal-card {
        background: #16181d;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 10px;
        max-width: 560px;
        width: 90%;
        max-height: 80vh;
        overflow: auto;
      }
    `,
  ];
}

customElements.define("metamong-app", MetamongApp);
