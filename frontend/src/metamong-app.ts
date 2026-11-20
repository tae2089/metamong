import { msg, str } from "@lit/localize";
import { LitElement, css, html, svg, type PropertyValues } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { clearLayouts } from "./canvas-layout";
import {
  errorText,
  isAppClosing,
  isFolderTrustRequired,
  isLoginRequired,
  isMCPApprovalRequired,
  isNotificationsUnavailable,
} from "./errors";
import "./metamong-api-settings";
import "./metamong-login";
import "./metamong-folder-trust";
import "./metamong-mcp-approval";
import "./metamong-notices";
import "./metamong-session";
import {
  addNotice,
  alertFor,
  alertText,
  alertTitle,
  noticeFor,
  readNotices,
  running,
  writeNotices,
  type Notice,
} from "./notices";
import { closeIcon, reopenIcon } from "./icons";
import { controls } from "./styles";
import {
  closeSession,
  cancelLogin,
  listSessions,
  loginStatus,
  newSession,
  notifyDesktop,
  onSessionChanged,
  reopenSession,
  forkSession,
  showError,
  startWindowDrag,
  toggleWindowZoom,
  type SessionInfo,
  type SessionStatus,
} from "./wails";
import type { ReopenRequest } from "./metamong-chat";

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

/** The name to show for a session; Go sends an empty title until there is one (spec §4.14). */
function sessionTitle(title: string): string {
  return title || msg("New session");
}

/** Session changes as (before, after) pairs, in the order they came. */
type Changes = [SessionInfo | undefined, SessionInfo][];

/** localStorage key for the agent panel state (docs/frontend.md). */
const panelKey = "metamong.agentPanel";

/** Storage can be blocked; the panel then starts expanded. */
function readPanelOpen(): boolean {
  try {
    return localStorage.getItem(panelKey) !== "closed";
  } catch {
    return true;
  }
}

/** localStorage key for the session sidebar state (docs/frontend.md). */
const sidebarKey = "metamong.sidebar";

/** Whether the mouse event happened on a button. */
function onButton(ev: MouseEvent): boolean {
  return ev.composedPath().some((t) => t instanceof HTMLButtonElement);
}

/** Storage can be blocked; the sidebar then starts expanded. */
function readSidebarOpen(): boolean {
  try {
    return localStorage.getItem(sidebarKey) !== "closed";
  } catch {
    return true;
  }
}

/** localStorage key for the agent panel width in px. */
const widthKey = "metamong.agentPanelWidth";
const minPanelWidth = 280;

/** A missing, blocked or broken value starts with the default width (0). */
function readPanelWidth(): number {
  try {
    const n = Number(localStorage.getItem(widthKey));
    return Number.isFinite(n) && n >= minPanelWidth ? Math.round(n) : 0;
  } catch {
    return 0;
  }
}

function writeStored(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The state only lasts for this run when storage is blocked.
  }
}

/**
 * Session sidebar and views (spec §4.7). Every session stays mounted while it
 * is listed, so hidden sessions keep receiving terminal output and chat
 * messages.
 */
export class MetamongApp extends LitElement {
  static override properties = {
    sessions: { state: true },
    activeId: { state: true },
    loading: { state: true },
    loadError: { state: true },
    panelOpen: { state: true },
    panelWidth: { state: true },
    sidebarOpen: { state: true },
    notices: { state: true },
    loginNeeded: { state: true },
    loginAsked: { state: true },
    trustAsked: { state: true },
    mcpAsked: { state: true },
  };

  declare sessions: SessionInfo[];
  /** Notices not yet confirmed, newest first (docs/frontend.md). */
  declare notices: Notice[];
  declare activeId: string;
  declare loading: boolean;
  declare loadError: string;
  /** False while the user has collapsed the agent panel of every session. */
  declare panelOpen: boolean;
  /** The agent panel width in px for every session; 0 uses the default. */
  declare panelWidth: number;
  /** False while the user has collapsed the session sidebar. */
  declare sidebarOpen: boolean;
  /** True while Claude Code has no login; the empty state shows the login card (spec §4.2.1). */
  declare loginNeeded: boolean;
  /** True after a session start needed a login; the login card shows over open sessions. */
  declare loginAsked: boolean;
  /** Set while the folder trust card is open (spec §4.2.3). */
  declare trustAsked: boolean;
  /** Set while the MCP approval card is open (spec §4.2.2). */
  declare mcpAsked: boolean;
  private unsubscribe?: () => void;
  /** Sessions that closed while the initial list was loading. */
  private closedDuringLoad = new Set<string>();
  /** The listed session ids; a new array only when the ids change, so the bell does not redraw on every status change. */
  private sessionIds: string[] = [];
  /** Sessions that changed while the initial list was loading; their notices wait for the list. */
  private changedDuringLoad = new Set<string>();

  static override styles = [
    controls,
    css`
      :host {
        display: grid;
        grid-template-rows: 50px 1fr;
        grid-template-columns: auto 1fr;
        height: 100vh;
        background: var(--mm-bg);
      }
      /* The title bar drags the window (onBarDown). Its buttons stay
         clickable because a press on them never starts a drag. */
      .titlebar {
        grid-column: 1 / -1;
        display: flex;
        align-items: center;
        padding: 0 10px 0 80px;
        color: var(--mm-muted);
        background: var(--mm-titlebar);
        border-bottom: 1px solid var(--mm-border);
        user-select: none;
      }
      .sidebar {
        display: flex;
        flex-direction: column;
        width: 220px;
        min-height: 0;
        background: var(--mm-chrome);
        border-right: 1px solid var(--mm-border);
      }
      .sidebar[hidden] {
        display: none;
      }
      .sidebar-head {
        display: flex;
        align-items: center;
        height: 36px;
        padding: 0 6px 0 14px;
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.04em;
        color: var(--mm-muted);
      }
      [role="tablist"] {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-height: 0;
        padding: 0 6px 8px;
        overflow-y: auto;
      }
      [role="tab"] {
        display: flex;
        gap: 8px;
        align-items: center;
        min-height: 32px;
        padding: 0 4px 0 10px;
        cursor: pointer;
        color: var(--mm-muted);
        border-radius: 6px;
      }
      [role="tab"]:hover {
        color: var(--mm-text);
        background: var(--mm-surface);
      }
      [role="tab"][aria-selected="true"] {
        color: var(--mm-text);
        background: var(--mm-raised);
      }
      [role="tab"]:focus-visible {
        outline: 2px solid var(--mm-accent);
        outline-offset: -2px;
      }
      /* The close button shows only on hover or focus; the reopen button of an
         exited session always shows (docs/frontend.md). */
      [role="tab"] button {
        padding: 0 4px;
        color: var(--mm-muted);
        opacity: 0;
      }
      [role="tab"]:hover button,
      [role="tab"]:focus-within button,
      [role="tab"] button.reopen {
        opacity: 1;
      }
      .dot {
        flex: none;
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--mm-muted);
      }
      .dot.working {
        background: var(--mm-accent);
      }
      .dot.blocked {
        background: var(--mm-warn);
      }
      .dot.done {
        background: var(--mm-text);
      }
      .dot.exited {
        background: transparent;
        border: 1px solid var(--mm-muted);
      }
      /* A fixed column keeps the session view in place while the sidebar is
         hidden; the empty auto column then takes no width. */
      .content {
        grid-column: 2;
        display: grid;
        min-width: 0;
        min-height: 0;
      }
      .title {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .status {
        font-size: 11px;
        color: var(--mm-muted);
        white-space: nowrap;
      }
      .status.blocked {
        color: var(--mm-warn);
      }
      .spacer {
        flex: 1;
      }
      button.icon[aria-expanded="true"] {
        color: var(--mm-text);
      }
      .main {
        position: relative;
        min-height: 0;
      }
      .login-over {
        position: absolute;
        inset: 0;
        z-index: 10;
        overflow: auto;
        background: color-mix(in srgb, var(--mm-bg) 85%, transparent);
      }
      .login-close {
        position: absolute;
        top: 8px;
        right: 8px;
      }
      .empty,
      .error {
        padding: 16px;
        color: var(--mm-muted);
      }
      .empty p {
        margin: 0 0 12px;
      }
      .empty .start {
        padding: 6px 14px;
        border: 1px solid var(--mm-border);
        border-radius: var(--mm-radius);
        background: var(--mm-surface);
        color: var(--mm-text);
        cursor: pointer;
      }
      .error {
        color: var(--mm-danger);
      }
    `,
  ];

  constructor() {
    super();
    this.sessions = [];
    this.activeId = "";
    this.loading = true;
    this.loadError = "";
    this.panelOpen = readPanelOpen();
    this.panelWidth = readPanelWidth();
    this.sidebarOpen = readSidebarOpen();
    this.notices = readNotices();
    this.loginNeeded = false;
    this.loginAsked = false;
    this.trustAsked = false;
    this.mcpAsked = false;
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (!changed.has("sessions")) return;
    const ids = this.sessions.map((s) => s.session_id);
    if (ids.length !== this.sessionIds.length || ids.some((id, i) => id !== this.sessionIds[i])) {
      this.sessionIds = ids;
    }
  }

  override connectedCallback() {
    super.connectedCallback();
    // Subscribe before loading so a change during the load is not lost.
    this.unsubscribe = onSessionChanged((s) => this.apply(s));
    // Capture phase, so Cmd+B works while the terminal or a text box has focus.
    window.addEventListener("keydown", this.onShortcut, true);
    void this.load();
    void this.checkLogin();
  }

  override disconnectedCallback() {
    window.removeEventListener("keydown", this.onShortcut, true);
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    super.disconnectedCallback();
  }

  private async load() {
    this.loading = true;
    this.closedDuringLoad.clear();
    this.changedDuringLoad.clear();
    try {
      const list = await listSessions();
      // Events during the load are newer than the list.
      const seen = new Map(this.sessions.map((s) => [s.session_id, s]));
      const listed = list.filter((s) => !this.closedDuringLoad.has(s.session_id));
      const ids = new Set(listed.map((s) => s.session_id));
      this.sessions = [
        ...listed.map((s) => seen.get(s.session_id) ?? s),
        ...this.sessions.filter((s) => !ids.has(s.session_id)),
      ];
      this.noticeLoadChanges(list);
    } catch (err) {
      this.loadError = errorText(err);
    } finally {
      this.loading = false;
      this.closedDuringLoad.clear();
      this.changedDuringLoad.clear();
    }
    if (!this.sessions.some((s) => s.session_id === this.activeId)) {
      this.activeId = this.sessions[0]?.session_id ?? "";
    }
  }

  private apply(s: SessionInfo) {
    const i = this.sessions.findIndex((x) => x.session_id === s.session_id);
    if (this.loading) {
      this.changedDuringLoad.add(s.session_id);
    } else if (this.heldDuringReopen.has(s.session_id)) {
      this.heldDuringReopen.get(s.session_id)?.push([this.sessions[i], s]);
    } else if (this.mutedAfterFailedReopen.has(s.session_id)) {
      if (!running(s)) {
        this.mutedAfterFailedReopen.delete(s.session_id);
      }
    } else {
      const draft = noticeFor(this.sessions[i], s);
      if (draft) this.setNotices(addNotice(this.notices, draft));
      this.alert(this.sessions[i], s);
    }
    if (s.status === "closed") {
      if (this.loading) this.closedDuringLoad.add(s.session_id);
      if (i === -1) return;
      this.sessions = this.sessions.toSpliced(i, 1);
      if (this.activeId === s.session_id) {
        // The next session in the list now sits at i; otherwise take the previous one.
        this.activeId = (this.sessions[i] ?? this.sessions[i - 1])?.session_id ?? "";
      }
      return;
    }
    if (i === -1) {
      this.sessions = [...this.sessions, s];
      if (this.activeId === "") this.activeId = s.session_id;
    } else {
      this.sessions = this.sessions.with(i, s);
    }
  }

  /**
   * A change during the load is told against the listed session, not as a
   * new one: a restored session is not told (docs/spec.md §4.7).
   */
  private noticeLoadChanges(list: SessionInfo[]) {
    for (const id of this.changedDuringLoad) {
      const after = this.sessions.find((s) => s.session_id === id);
      if (!after) continue;
      const draft = noticeFor(
        list.find((s) => s.session_id === id),
        after,
      );
      if (draft) this.setNotices(addNotice(this.notices, draft));
    }
  }

  /**
   * Tells the changes held back during a reopen that started the agent, in the
   * order they came (docs/spec.md §4.7).
   */
  private noticeHeld(held: Changes) {
    for (const [before, after] of held) {
      const draft = noticeFor(before, after);
      if (draft) this.setNotices(addNotice(this.notices, draft));
    }
  }

  /** Sends a desktop notification while the window is in the background (docs/spec.md §4.7). */
  private alert(before: SessionInfo | undefined, after: SessionInfo) {
    const kind = alertFor(before, after);
    if (!kind || document.hasFocus()) return;
    notifyDesktop(alertTitle(after.title), alertText(kind)).catch((err: unknown) => {
      // Notifications the user turned off, or dev mode outside the app bundle, are not an error.
      if (!isNotificationsUnavailable(err)) console.warn("desktop notification failed", err);
    });
  }

  private setNotices(list: Notice[]) {
    this.notices = list;
    writeNotices(list);
  }

  private confirmNotice(e: CustomEvent<string>) {
    this.setNotices(this.notices.filter((n) => n.id !== e.detail));
  }

  private openNotice(e: CustomEvent<string>) {
    if (this.sessions.some((s) => s.session_id === e.detail)) this.activeId = e.detail;
  }

  /** Shows the login card when Claude Code has no login. An unreadable status shows nothing; starting a session reports it. */
  private async checkLogin() {
    try {
      if (!(await loginStatus())) this.loginNeeded = true;
    } catch {
      // A session start reports the same failure with its reason.
    }
  }

  private askLogin() {
    this.loginNeeded = true;
    this.loginAsked = true;
  }

  private loginDone() {
    this.loginNeeded = false;
    this.loginAsked = false;
  }

  /** Closes the login card over open sessions and ends a login it started. */
  private async closeLogin() {
    this.loginAsked = false;
    try {
      await cancelLogin();
    } catch (err) {
      await showError(msg("Could not cancel the login"), errorText(err));
    }
  }

  private async create() {
    try {
      const model = this.renderRoot.querySelector<HTMLSelectElement>("#new-session-model")?.value;
      this.activeId = await newSession(model);
    } catch (err) {
      if (isAppClosing(err)) return;
      if (isLoginRequired(err)) {
        this.askLogin();
        return;
      }
      if (isFolderTrustRequired(err)) {
        this.trustAsked = true;
        return;
      }
      if (isMCPApprovalRequired(err)) {
        this.mcpAsked = true;
        return;
      }
      await showError(msg("Could not start a new session"), errorText(err));
    }
  }

  private async fork(sessionId: string, through?: string) {
    try {
      this.activeId = await forkSession(sessionId, through);
    } catch (err) {
      if (isAppClosing(err)) return;
      if (isLoginRequired(err)) {
        this.askLogin();
        return;
      }
      if (isFolderTrustRequired(err)) {
        this.trustAsked = true;
        return;
      }
      if (isMCPApprovalRequired(err)) {
        this.mcpAsked = true;
        return;
      }
      await showError(msg("Could not fork the conversation"), errorText(err));
    }
  }

  private async chooseSavedSession() {
    this.sidebarOpen = true;
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLButtonElement>('.sidebar [role="tab"]')?.focus();
  }

  private togglePanel() {
    this.panelOpen = !this.panelOpen;
    writeStored(panelKey, this.panelOpen ? "open" : "closed");
  }

  private resizePanel(e: CustomEvent<number>) {
    this.panelWidth = Math.max(minPanelWidth, Math.round(e.detail));
    writeStored(widthKey, String(this.panelWidth));
  }

  private async close(e: Event, sessionId: string) {
    e.stopPropagation();
    try {
      await closeSession(sessionId);
      clearLayouts(sessionId);
      try {
        localStorage.removeItem(`metamong.chat.queue.${sessionId}`);
      } catch {
        // The session still closes if browser storage is unavailable.
      }
    } catch (err) {
      if (isAppClosing(err)) return;
      await showError(msg("Could not close the session"), errorText(err));
    }
  }

  /**
   * Sessions with a reopen in flight, with the changes received meanwhile. A
   * second press would fail as not exited.
   */
  private readonly heldDuringReopen = new Map<string, Changes>();
  /**
   * Sessions whose reopen failed before its changes came; their changes tell
   * nothing until the agent is exited or closed (docs/frontend.md).
   */
  private readonly mutedAfterFailedReopen = new Set<string>();

  /** Reopens the session and reports whether this call started it. */
  private async reopen(sessionId: string): Promise<boolean> {
    if (this.heldDuringReopen.has(sessionId)) return false;
    const held: Changes = [];
    this.heldDuringReopen.set(sessionId, held);
    this.mutedAfterFailedReopen.delete(sessionId);
    try {
      await reopenSession(sessionId);
      this.heldDuringReopen.delete(sessionId);
      this.noticeHeld(held);
      return true;
    } catch (err) {
      this.heldDuringReopen.delete(sessionId);
      if (!held.some(([, after]) => !running(after))) {
        this.mutedAfterFailedReopen.add(sessionId);
      }
      if (isAppClosing(err)) return false;
      if (isLoginRequired(err)) {
        this.askLogin();
        return false;
      }
      if (isFolderTrustRequired(err)) {
        this.trustAsked = true;
        return false;
      }
      if (isMCPApprovalRequired(err)) {
        this.mcpAsked = true;
        return false;
      }
      await showError(msg("Could not reopen the session"), errorText(err));
      return false;
    }
  }

  /** Set by a first press on the title bar; the next move starts a drag. */
  private dragArmed = false;

  private onBarDown(ev: MouseEvent) {
    this.dragArmed = ev.button === 0 && ev.detail === 1 && !onButton(ev);
  }

  private onBarMove(ev: MouseEvent) {
    if (!this.dragArmed || (ev.buttons & 1) === 0) return;
    this.dragArmed = false;
    startWindowDrag();
  }

  private onBarUp() {
    this.dragArmed = false;
  }

  private onBarDoubleClick(ev: MouseEvent) {
    if (!onButton(ev)) toggleWindowZoom();
  }

  /** Cmd+B toggles the sidebar, Cmd+L the agent panel, and Cmd+F opens the
   *  search of the active session's view, opening a closed panel first. The
   *  key position (code) is checked, not the character, so they also work
   *  with a Korean input source. */
  private onShortcut = (ev: KeyboardEvent) => {
    if (!ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
    if (ev.code !== "KeyB" && ev.code !== "KeyL" && ev.code !== "KeyF") return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.code === "KeyB") this.toggleSidebar();
    else if (ev.code === "KeyL") this.togglePanel();
    else void this.openSearch();
  };

  private async openSearch() {
    if (!this.panelOpen) this.togglePanel();
    await this.updateComplete;
    const session = [...this.renderRoot.querySelectorAll("metamong-session")].find(
      (element) => element.info.session_id === this.activeId,
    );
    if (!session) return;
    // The panel opens with the session's next render.
    await session.updateComplete;
    session.openSearch();
  }

  private toggleSidebar() {
    this.sidebarOpen = !this.sidebarOpen;
    writeStored(sidebarKey, this.sidebarOpen ? "open" : "closed");
  }

  private async onTabKeydown(e: KeyboardEvent, sessionId: string) {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      this.activeId = sessionId;
      return;
    }
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const i = this.sessions.findIndex((s) => s.session_id === sessionId);
    const next = this.sessions[i + step];
    if (!next) return;
    this.activeId = next.session_id;
    await this.updateComplete;
    this.shadowRoot
      ?.querySelector<HTMLElement>(`[role="tab"][data-session="${next.session_id}"]`)
      ?.focus();
  }

  override render() {
    return html`
      <div
        class="titlebar"
        @mousedown=${this.onBarDown}
        @mousemove=${this.onBarMove}
        @mouseup=${this.onBarUp}
        @dblclick=${this.onBarDoubleClick}
      >
        <span class="spacer"></span>
        <button
          type="button"
          class="icon"
          aria-label=${msg("Canvas API settings")}
          title=${msg("Canvas API settings")}
          @click=${() => this.renderRoot.querySelector("metamong-api-settings")?.open()}
        >
          ⚙
        </button>
        <metamong-api-settings></metamong-api-settings>
        <metamong-notices
          .notices=${this.notices}
          .sessionIds=${this.sessionIds}
          @notice-confirm=${this.confirmNotice}
          @notice-confirm-all=${() => this.setNotices([])}
          @notice-open=${this.openNotice}
        ></metamong-notices>
        <button
          type="button"
          class="icon"
          aria-label=${msg("Agent panel")}
          title=${msg("Agent panel")}
          aria-expanded=${this.panelOpen ? "true" : "false"}
          @click=${this.togglePanel}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3">
            <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
            <path d="M10 2.5v11" />
            ${this.panelOpen ? svg`<path d="M10 2.5h3a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-3z" fill="currentColor" />` : null}
          </svg>
        </button>
      </div>
      <nav class="sidebar" aria-label=${msg("Session list")} ?hidden=${!this.sidebarOpen}>
        <div class="sidebar-head">
          <span>${msg("Sessions")}</span>
          <span class="spacer"></span>
          <select
            id="new-session-model"
            aria-label=${msg("New session model")}
            title=${msg("New session model")}
          >
            <option value="">${msg("Default")}</option>
            <option value="sonnet">Sonnet</option>
            <option value="opus">Opus</option>
            <option value="haiku">Haiku</option>
          </select>
          <button
            type="button"
            class="icon"
            aria-label=${msg("New session")}
            title=${msg("New session")}
            @click=${this.create}
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M8 3v10M3 8h10" />
            </svg>
          </button>
        </div>
        <div role="tablist" aria-label=${msg("Sessions")} aria-orientation="vertical">
          ${repeat(
            this.sessions,
            (s) => s.session_id,
            (s) => this.renderTab(s),
          )}
        </div>
      </nav>
      <div class="content">
        <div class="main">
          ${this.renderStatus()} ${this.renderSetupCard()}
          ${repeat(
            this.sessions,
            (s) => s.session_id,
            (s) =>
              html`<metamong-session
                role="tabpanel"
                .info=${s}
                ?active=${s.session_id === this.activeId}
                .panelOpen=${this.panelOpen}
                .panelWidth=${this.panelWidth}
                @panel-resize=${this.resizePanel}
                @reopen=${(event: CustomEvent<ReopenRequest | null>) =>
                  void this.reopen(s.session_id).then(
                    (ok) => event.detail?.settled(ok),
                    () => event.detail?.settled(false),
                  )}
                @new-session=${this.create}
                @fork-session=${(event: CustomEvent<string | undefined>) => this.fork(s.session_id, event.detail)}
                @resume-session=${this.chooseSavedSession}
                ?hidden=${s.session_id !== this.activeId}
              ></metamong-session>`,
          )}
        </div>
      </div>
    `;
  }

  private renderTab(s: SessionInfo) {
    const selected = s.session_id === this.activeId;
    const status = s.status === "closed" ? "" : statusLabel(s.status);
    return html`<div
      role="tab"
      data-session=${s.session_id}
      aria-selected=${selected ? "true" : "false"}
      tabindex=${selected ? 0 : -1}
      @click=${() => (this.activeId = s.session_id)}
      @keydown=${(e: KeyboardEvent) => this.onTabKeydown(e, s.session_id)}
    >
      <span class="dot ${s.status}"></span>
      <span class="title">${sessionTitle(s.title)}</span>
      <span class="status ${s.status}">${status}</span>
      ${
        s.status === "exited"
          ? html`<button
              type="button"
              class="reopen"
              aria-label=${msg("Reopen session")}
              title=${msg("Reopen")}
              @click=${(e: Event) => {
                e.stopPropagation();
                void this.reopen(s.session_id);
              }}
            >
              ${reopenIcon(12)}
            </button>`
          : null
      }
      <button
        type="button"
        aria-label=${msg("Close session")}
        @click=${(e: Event) => this.close(e, s.session_id)}
      >
        <svg
          viewBox="0 0 16 16"
          width="12"
          height="12"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
        >
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      </button>
    </div>`;
  }

  /**
   * The login card: in place of the empty state, or over the open sessions
   * after a session start needed a login. Only the card over sessions closes.
   */
  private renderLogin() {
    if (this.loading) return null;
    if (this.sessions.length === 0) {
      if (!this.loginNeeded) return null;
      return html`<metamong-login @login-done=${this.loginDone}></metamong-login>`;
    }
    if (!this.loginAsked) return null;
    return html`<div class="login-over">
      <button
        type="button"
        class="icon login-close"
        aria-label=${msg("Close login")}
        title=${msg("Close login")}
        @click=${this.closeLogin}
      >
        ${closeIcon(14)}
      </button>
      <metamong-login @login-done=${this.loginDone}></metamong-login>
    </div>`;
  }

  /**
   * The first setup card a start needs: login, then folder trust (spec
   * §4.2.3), then MCP approval (spec §4.2.2).
   */
  private renderSetupCard() {
    return this.renderLogin() ?? this.renderFolderTrust() ?? this.renderMCPApproval();
  }

  /** The folder trust card over the main area after a start needed trust (spec §4.2.3). */
  private renderFolderTrust() {
    if (!this.trustAsked) return null;
    return html`<div class="login-over">
      <button
        type="button"
        class="icon login-close"
        aria-label=${msg("Close folder trust")}
        title=${msg("Close folder trust")}
        @click=${this.closeFolderTrust}
      >
        ${closeIcon(14)}
      </button>
      <metamong-folder-trust @folder-trust-done=${this.closeFolderTrust}></metamong-folder-trust>
    </div>`;
  }

  private closeFolderTrust() {
    this.trustAsked = false;
  }

  /** The MCP approval card over the main area after a start needed a decision (spec §4.2.2). */
  private renderMCPApproval() {
    if (!this.mcpAsked) return null;
    return html`<div class="login-over">
      <button
        type="button"
        class="icon login-close"
        aria-label=${msg("Close MCP approval")}
        title=${msg("Close MCP approval")}
        @click=${this.closeMCPApproval}
      >
        ${closeIcon(14)}
      </button>
      <metamong-mcp-approval @mcp-approval-done=${this.closeMCPApproval}></metamong-mcp-approval>
    </div>`;
  }

  private closeMCPApproval() {
    this.mcpAsked = false;
  }

  private renderStatus() {
    if (this.loadError) {
      return html`<p class="error">${msg(str`Could not load the sessions: ${this.loadError}`)}</p>`;
    }
    if (this.loading) {
      return html`<p class="empty">Loading…</p>`;
    }
    if (this.sessions.length === 0) {
      if (this.loginNeeded) return null;
      return html`<div class="empty">
        <p>${msg("No open sessions.")}</p>
        <button type="button" class="start" @click=${this.create}>${msg("New session")}</button>
      </div>`;
    }
    return null;
  }
}

customElements.define("metamong-app", MetamongApp);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-app": MetamongApp;
  }
}
