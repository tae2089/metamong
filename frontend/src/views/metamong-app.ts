import { msg, str } from "@lit/localize";
import { LitElement, css, html } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { clearLayouts } from "../lib/canvas-layout";
import { errorText, isAppClosing, isNotificationsUnavailable } from "../lib/errors";
import { setLocale } from "../lib/i18n";
import {
  closeIcon,
  gearIcon,
  modsIcon,
  plugIcon,
  sidebarLeftIcon,
  sidebarRightIcon,
} from "../lib/icons";
import "./metamong-api-settings";
import "./metamong-mods";
import type { PromoteModTarget } from "./metamong-mods";
import "../components/metamong-notices";
import "./metamong-session";
import "./metamong-settings";
import { TooltipController, tooltipStyles } from "../components/tooltip";
import {
  addNotice,
  alertFor,
  alertText,
  alertTitle,
  noticeFor,
  readNotices,
  writeNotices,
  type Notice,
} from "../lib/notices";
import { controls } from "../lib/styles";
import {
  closeSession,
  getSettings,
  listSessions,
  newSession,
  notifyDesktop,
  onSessionChanged,
  showError,
  startWindowDrag,
  toggleWindowZoom,
  type AppSettings,
  type SessionInfo,
  type SessionStatus,
  type SettingsView,
} from "../lib/wails";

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

const sidebarKey = "metamong.leftSidebar";
const panelKey = "metamong.agentPanel";
const titlesKey = "metamong.sessionTitles";

function readSessionTitles(): Record<string, string> {
  try {
    const raw = localStorage.getItem(titlesKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeSessionTitles(titles: Record<string, string>): void {
  try {
    localStorage.setItem(titlesKey, JSON.stringify(titles));
  } catch {
    // ignore storage errors
  }
}

function readSidebarOpen(): boolean {
  try {
    return localStorage.getItem(sidebarKey) !== "closed";
  } catch {
    return true;
  }
}

function readPanelOpen(): boolean {
  try {
    return localStorage.getItem(panelKey) !== "closed";
  } catch {
    return true;
  }
}

export class MetamongApp extends LitElement {
  private readonly tooltip = new TooltipController(this);

  static override properties = {
    sessions: { state: true },
    activeId: { state: true },
    starting: { state: true },
    sidebarOpen: { state: true },
    panelOpen: { state: true },
    showAPISettings: { state: true },
    showMods: { state: true },
    showSettings: { state: true },
    appSettings: { state: true },
    promoteTarget: { state: true },
    notices: { state: true },
    sessionQuery: { state: true },
    customTitles: { state: true },
    editingSessionId: { state: true },
    editingTitle: { state: true },
  };

  declare private sessions: SessionInfo[];
  declare private activeId: string;
  declare private starting: boolean;
  declare private sidebarOpen: boolean;
  declare private panelOpen: boolean;
  declare private showAPISettings: boolean;
  declare private showMods: boolean;
  declare private showSettings: boolean;
  declare private appSettings?: AppSettings;
  declare private promoteTarget?: PromoteModTarget;
  declare private notices: Notice[];
  declare private sessionQuery: string;
  declare private customTitles: Record<string, string>;
  declare private editingSessionId: string;
  declare private editingTitle: string;
  private offSession?: () => void;

  constructor() {
    super();
    this.sessions = [];
    this.activeId = "";
    this.starting = false;
    this.sidebarOpen = readSidebarOpen();
    this.panelOpen = readPanelOpen();
    this.showAPISettings = false;
    this.showMods = false;
    this.showSettings = false;
    this.notices = readNotices();
    this.sessionQuery = "";
    this.customTitles = readSessionTitles();
    this.editingSessionId = "";
    this.editingTitle = "";
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.offSession = onSessionChanged((next) => this.applySessionChange(next));
    window.addEventListener("keydown", this.handleGlobalKeyDown);
    void this.loadSessions();
    void this.loadSettings();
  }

  override disconnectedCallback(): void {
    window.removeEventListener("keydown", this.handleGlobalKeyDown);
    this.offSession?.();
    super.disconnectedCallback();
  }

  private handleGlobalKeyDown = (e: KeyboardEvent): void => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey && !e.shiftKey && e.key === ",") {
      e.preventDefault();
      this.showSettings = !this.showSettings;
      if (this.showSettings) {
        this.showMods = false;
        this.showAPISettings = false;
      }
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "n") {
      e.preventDefault();
      void this.handleNewSession();
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "b") {
      e.preventDefault();
      this.toggleSidebar();
      return;
    }
    if (mod && !e.altKey && e.shiftKey && e.key.toLowerCase() === "b") {
      e.preventDefault();
      this.togglePanel();
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "l") {
      e.preventDefault();
      if (!this.panelOpen) this.togglePanel();
      void this.updateComplete.then(() => {
        const sess = this.renderRoot.querySelector("metamong-session") as
          (HTMLElement & { focusChat?: () => void }) | null;
        sess?.focusChat?.();
      });
      return;
    }
    if (e.key === "Escape" && (this.showSettings || this.showMods || this.showAPISettings)) {
      this.showSettings = false;
      this.showMods = false;
      this.showAPISettings = false;
      this.promoteTarget = undefined;
    }
  };

  private async loadSettings(): Promise<void> {
    try {
      const view = await getSettings();
      this.appSettings = view.settings;
      if (view.settings.locale === "ko" || view.settings.locale === "en") {
        await setLocale(view.settings.locale);
      }
    } catch {
      // ignore non-critical settings bootstrap errors
    }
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
      if (kind && this.shouldNotify(kind)) {
        void notifyDesktop(alertTitle(next.title), alertText(kind)).catch((err) => {
          if (!isNotificationsUnavailable(err)) {
            // ignore non-critical notification failures
          }
        });
      }
    }
  }

  private shouldNotify(kind: "finished" | "waiting" | "ended"): boolean {
    if (!this.appSettings) return true;
    switch (kind) {
      case "finished":
        return this.appSettings.notify_finished;
      case "waiting":
        return this.appSettings.notify_waiting;
      case "ended":
        return this.appSettings.notify_ended;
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

  private displayTitle(s: SessionInfo): string {
    return this.customTitles[s.session_id] || sessionTitle(s.title);
  }

  private startRename(s: SessionInfo): void {
    this.editingSessionId = s.session_id;
    this.editingTitle = this.displayTitle(s);
    void this.updateComplete.then(() => {
      const input = this.renderRoot.querySelector(".s-rename-input") as HTMLInputElement | null;
      input?.focus();
      input?.select();
    });
  }

  private commitRename(sessionId: string): void {
    if (this.editingSessionId !== sessionId) return;
    const trimmed = this.editingTitle.trim();
    const next = trimmed
      ? { ...this.customTitles, [sessionId]: trimmed }
      : Object.fromEntries(Object.entries(this.customTitles).filter(([k]) => k !== sessionId));
    this.customTitles = next;
    writeSessionTitles(next);
    this.editingSessionId = "";
    this.editingTitle = "";
  }

  private cancelRename(): void {
    this.editingSessionId = "";
    this.editingTitle = "";
  }

  private async handleClose(sessionId: string): Promise<void> {
    try {
      await closeSession(sessionId);
      if (sessionId in this.customTitles) {
        const next = Object.fromEntries(
          Object.entries(this.customTitles).filter(([k]) => k !== sessionId),
        );
        this.customTitles = next;
        writeSessionTitles(next);
      }
    } catch (err) {
      if (!isAppClosing(err)) {
        await showError(msg("Could not close session"), errorText(err));
      }
    }
  }

  private toggleSidebar(): void {
    this.sidebarOpen = !this.sidebarOpen;
    try {
      localStorage.setItem(sidebarKey, this.sidebarOpen ? "open" : "closed");
    } catch {
      // ignore storage errors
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
    return html`
      <div class="shell">
        <header
          class="titlebar"
          @mousedown=${(e: MouseEvent) => {
            if ((e.target as HTMLElement).closest("button, metamong-notices")) return;
            startWindowDrag();
          }}
          @dblclick=${(e: MouseEvent) => {
            if ((e.target as HTMLElement).closest("button, metamong-notices")) return;
            toggleWindowZoom();
          }}
        >
          <div class="titlebar-left">
            <button
              class="tb-icon-btn sidebar-toggle-left ${this.sidebarOpen ? "active" : ""}"
              type="button"
              aria-label=${this.sidebarOpen ? msg("Hide sessions sidebar") : msg("Show sessions sidebar")}
              aria-pressed=${this.sidebarOpen ? "true" : "false"}
              data-tooltip=${this.sidebarOpen ? msg("Hide sessions sidebar") : msg("Show sessions sidebar")}
              @click=${this.toggleSidebar}
            >
              ${sidebarLeftIcon(15)}
            </button>
            <img class="brand-logo" src="/logo.png" alt="" width="18" height="18" />
            <span class="brand">Metamong</span>
          </div>
          <div class="titlebar-right">
            <button
              class="tb-icon-btn ${this.showMods ? "active" : ""}"
              type="button"
              aria-label=${msg("Mods")}
              aria-pressed=${this.showMods ? "true" : "false"}
              data-tooltip=${msg("Manage custom canvas mods")}
              @click=${() => {
                this.promoteTarget = undefined;
                this.showMods = !this.showMods;
              }}
            >
              ${modsIcon(15)}
            </button>
            <button
              class="tb-icon-btn ${this.showAPISettings ? "active" : ""}"
              type="button"
              aria-label=${msg("Canvas API")}
              aria-pressed=${this.showAPISettings ? "true" : "false"}
              data-tooltip=${msg("Canvas API settings")}
              @click=${() => {
                this.showAPISettings = !this.showAPISettings;
              }}
            >
              ${plugIcon(15)}
            </button>
            <button
              class="tb-icon-btn ${this.showSettings ? "active" : ""}"
              type="button"
              aria-label=${msg("Settings")}
              aria-pressed=${this.showSettings ? "true" : "false"}
              data-tooltip=${msg("Settings (⌘,)")}
              @click=${() => {
                this.showSettings = !this.showSettings;
              }}
            >
              ${gearIcon(15)}
            </button>
            <metamong-notices
              .notices=${this.notices}
              .sessionIds=${this.sessions.map((s) => s.session_id)}
              @notice-confirm=${(e: CustomEvent<string>) => {
                this.notices = this.notices.filter((n) => n.id !== e.detail);
                writeNotices(this.notices);
              }}
              @notice-confirm-all=${() => {
                this.notices = [];
                writeNotices([]);
              }}
              @notice-open=${(e: CustomEvent<string>) => {
                this.activeId = e.detail;
              }}
            ></metamong-notices>
            <span class="tb-divider" aria-hidden="true"></span>
            <button
              class="tb-icon-btn sidebar-toggle-right ${this.panelOpen ? "active" : ""}"
              type="button"
              aria-label=${this.panelOpen ? msg("Hide chat") : msg("Show chat")}
              aria-pressed=${this.panelOpen ? "true" : "false"}
              data-tooltip=${this.panelOpen ? msg("Hide chat panel") : msg("Show chat panel")}
              @click=${this.togglePanel}
            >
              ${sidebarRightIcon(15)}
            </button>
          </div>
        </header>

        <div class="body ${this.sidebarOpen ? "" : "sidebar-closed"}">
          ${
            this.sidebarOpen
              ? html`
                  <aside class="sidebar" aria-label=${msg("Sessions")}>
                    <div class="sidebar-header">
                      <button
                        class="new-btn"
                        type="button"
                        ?disabled=${this.starting}
                        @click=${() => void this.handleNewSession()}
                      >
                        + ${msg("New session")}
                      </button>
                    </div>
                    ${
                      this.sessions.length > 0
                        ? html`<div class="session-search-wrap">
                            <input
                              class="session-search"
                              type="search"
                              .value=${this.sessionQuery}
                              placeholder=${msg("Filter sessions…")}
                              aria-label=${msg("Filter sessions")}
                              @input=${(e: Event) => {
                                this.sessionQuery = (e.target as HTMLInputElement).value;
                              }}
                            />
                          </div>`
                        : ""
                    }

                    <div class="session-list" role="tablist">
                      ${repeat(
                        this.sessions.filter((s) => {
                          const q = this.sessionQuery.trim().toLowerCase();
                          return !q || this.displayTitle(s).toLowerCase().includes(q);
                        }),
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
                            ${
                              this.editingSessionId === s.session_id
                                ? html`<input
                                    class="s-rename-input"
                                    type="text"
                                    .value=${this.editingTitle}
                                    aria-label=${msg("Rename session")}
                                    @click=${(e: Event) => e.stopPropagation()}
                                    @input=${(e: Event) => {
                                      this.editingTitle = (e.target as HTMLInputElement).value;
                                    }}
                                    @keydown=${(e: KeyboardEvent) => {
                                      if (e.key === "Enter") {
                                        e.preventDefault();
                                        this.commitRename(s.session_id);
                                      } else if (e.key === "Escape") {
                                        e.preventDefault();
                                        this.cancelRename();
                                      }
                                    }}
                                    @blur=${() => this.commitRename(s.session_id)}
                                  />`
                                : html`<span
                                    class="s-title"
                                    @dblclick=${(e: Event) => {
                                      e.stopPropagation();
                                      this.startRename(s);
                                    }}
                                    >${this.displayTitle(s)}</span
                                  >`
                            }
                            <button
                              class="row-btn"
                              data-tooltip=${msg("Close session")}
                              aria-label=${msg(str`Close ${this.displayTitle(s)}`)}
                              @click=${(e: Event) => {
                                e.stopPropagation();
                                void this.handleClose(s.session_id);
                              }}
                            >
                              ${closeIcon(14)}
                            </button>
                          </div>
                        `,
                      )}
                    </div>
                  </aside>
                `
              : ""
          }

          <main class="main">
            ${
              this.sessions.length > 0
                ? repeat(
                    this.sessions,
                    (s) => s.session_id,
                    (s) => html`
                      <metamong-session
                        class="session-view"
                        ?hidden=${s.session_id !== this.activeId}
                        .sessionId=${s.session_id}
                        .session=${s}
                        .status=${s.status}
                        .panelOpen=${this.panelOpen}
                        .enabledModels=${this.appSettings?.enabled_models ?? []}
                        @promote-mod=${(e: CustomEvent<PromoteModTarget>) => {
                          this.promoteTarget = e.detail;
                          this.showMods = true;
                        }}
                      ></metamong-session>
                    `,
                  )
                : html`
                    <div class="welcome">
                      <img
                        class="welcome-logo"
                        src="/logo.png"
                        alt="Metamong"
                        width="64"
                        height="64"
                      />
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
          this.showSettings
            ? html`
                <div class="modal-backdrop" @click=${() => (this.showSettings = false)}>
                  <div
                    class="modal-card modal-card-wide"
                    @click=${(e: Event) => e.stopPropagation()}
                  >
                    <metamong-settings
                      @settings-updated=${(e: CustomEvent<SettingsView>) => {
                        this.appSettings = e.detail.settings;
                      }}
                      @close=${() => (this.showSettings = false)}
                    ></metamong-settings>
                  </div>
                </div>
              `
            : ""
        }
        ${this.tooltip.render()}
      </div>
    `;
  }

  static override styles = [
    controls,
    tooltipStyles,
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
        height: 54px;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0 14px 0 92px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        background: rgba(15, 17, 22, 0.9);
        user-select: none;
      }
      .titlebar-left {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .brand-logo {
        width: 18px;
        height: 18px;
        border-radius: 5px;
        object-fit: cover;
        flex-shrink: 0;
        pointer-events: none;
      }
      .brand {
        font-size: 13px;
        font-weight: 600;
        line-height: 1;
        letter-spacing: 0.02em;
      }
      .titlebar-right {
        display: flex;
        align-items: center;
        gap: 4px;
      }
      .tb-divider {
        width: 1px;
        height: 14px;
        background: rgba(255, 255, 255, 0.12);
        margin: 0 3px;
        flex-shrink: 0;
      }
      .tb-icon-btn {
        width: 28px;
        height: 28px;
        box-sizing: border-box;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 0;
        border-radius: 6px;
        border: 1px solid transparent;
        background: transparent;
        color: #9aa0a6;
        cursor: pointer;
        flex-shrink: 0;
      }
      .tb-icon-btn:hover {
        background: rgba(255, 255, 255, 0.08);
        color: #e8eaed;
      }
      .tb-icon-btn.active {
        background: rgba(255, 255, 255, 0.1);
        border-color: rgba(255, 255, 255, 0.12);
        color: #e8eaed;
      }
      .body {
        flex: 1;
        display: grid;
        grid-template-columns: 220px minmax(0, 1fr);
        min-height: 0;
      }
      .body.sidebar-closed {
        grid-template-columns: minmax(0, 1fr);
      }
      .sidebar {
        border-right: 1px solid rgba(255, 255, 255, 0.08);
        display: flex;
        flex-direction: column;
        background: rgba(13, 15, 19, 0.95);
        min-height: 0;
      }
      .sidebar-header {
        height: 44px;
        box-sizing: border-box;
        padding: 0 10px;
        display: flex;
        align-items: center;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        flex-shrink: 0;
      }
      .session-search-wrap {
        padding: 8px 10px 4px;
        flex-shrink: 0;
      }
      .session-search {
        width: 100%;
        box-sizing: border-box;
        height: 28px;
        padding: 0 9px;
        border-radius: 7px;
        border: 1px solid rgba(255, 255, 255, 0.09);
        background: rgba(255, 255, 255, 0.04);
        color: #e8eaed;
        font-size: 12px;
        outline: none;
      }
      .session-search:focus {
        border-color: rgba(96, 165, 250, 0.55);
      }
      .s-rename-input {
        flex: 1;
        min-width: 0;
        height: 22px;
        padding: 0 6px;
        border-radius: 5px;
        border: 1px solid rgba(96, 165, 250, 0.7);
        background: #14171f;
        color: #e8eaed;
        font-size: 12.5px;
        outline: none;
      }
      .new-btn {
        width: 100%;
        height: 28px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: #2563eb;
        color: #fff;
        border: none;
        border-radius: 7px;
        padding: 0 10px;
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
      }
      .new-btn:hover:not(:disabled) {
        background: #1d4ed8;
      }
      .session-list {
        flex: 1;
        overflow-y: auto;
        padding: 8px 10px;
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
      .session-view {
        flex: 1;
        min-height: 0;
      }
      .session-view[hidden] {
        display: none;
      }
      .welcome {
        margin: auto;
        text-align: center;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 10px;
      }
      .welcome-logo {
        width: 64px;
        height: 64px;
        border-radius: 16px;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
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
      .modal-card-wide {
        max-width: 820px;
        border-radius: 12px;
        overflow: hidden;
        box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
      }
    `,
  ];
}

customElements.define("metamong-app", MetamongApp);
