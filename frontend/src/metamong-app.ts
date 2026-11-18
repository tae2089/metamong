import { LitElement, css, html } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { isAppClosing } from "./errors";
import "./metamong-session";
import {
  closeSession,
  listSessions,
  newSession,
  onSessionChanged,
  showError,
  type SessionInfo,
  type SessionStatus,
} from "./wails";

const statusLabel: Record<Exclude<SessionStatus, "closed">, string> = {
  idle: "대기",
  working: "작업 중",
  blocked: "확인 필요",
  done: "완료",
  exited: "종료됨",
};

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Session tabs (spec §4.7). Every session stays mounted while its tab exists,
 * so hidden sessions keep receiving terminal output and chat messages.
 */
export class MetamongApp extends LitElement {
  static override properties = {
    sessions: { state: true },
    activeId: { state: true },
    loading: { state: true },
    loadError: { state: true },
  };

  declare sessions: SessionInfo[];
  declare activeId: string;
  declare loading: boolean;
  declare loadError: string;
  private unsubscribe?: () => void;
  /** Sessions that closed while the initial list was loading. */
  private closedDuringLoad = new Set<string>();

  static override styles = css`
    :host {
      display: grid;
      grid-template-rows: 50px auto 1fr;
      height: 100vh;
    }
    /* The top 50px is the native window drag area (InvisibleTitleBarHeight). */
    .titlebar {
      display: flex;
      align-items: center;
      padding-left: 80px;
      font-size: 13px;
      opacity: 0.6;
      user-select: none;
    }
    .tabs {
      display: flex;
      gap: 2px;
      align-items: stretch;
      padding: 0 8px;
      border-bottom: 1px solid #2a2d3a;
      overflow-x: auto;
    }
    [role="tablist"] {
      display: flex;
      gap: 2px;
    }
    [role="tab"] {
      display: flex;
      gap: 8px;
      align-items: center;
      padding: 6px 10px;
      max-width: 240px;
      cursor: pointer;
      border-radius: 6px 6px 0 0;
    }
    [role="tab"][aria-selected="true"] {
      background: #1a1d29;
    }
    .title {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .status {
      font-size: 11px;
      opacity: 0.6;
      white-space: nowrap;
    }
    .status.blocked {
      color: #ffd98a;
      opacity: 1;
    }
    .main {
      min-height: 0;
    }
    .empty,
    .error {
      padding: 16px;
      opacity: 0.6;
    }
    .error {
      color: #ff8a8a;
      opacity: 1;
    }
  `;

  constructor() {
    super();
    this.sessions = [];
    this.activeId = "";
    this.loading = true;
    this.loadError = "";
  }

  override connectedCallback() {
    super.connectedCallback();
    // Subscribe before loading so a change during the load is not lost.
    this.unsubscribe = onSessionChanged((s) => this.apply(s));
    void this.load();
  }

  override disconnectedCallback() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    super.disconnectedCallback();
  }

  private async load() {
    this.loading = true;
    this.closedDuringLoad.clear();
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
    } catch (err) {
      this.loadError = message(err);
    } finally {
      this.loading = false;
      this.closedDuringLoad.clear();
    }
    if (!this.sessions.some((s) => s.session_id === this.activeId)) {
      this.activeId = this.sessions[0]?.session_id ?? "";
    }
  }

  private apply(s: SessionInfo) {
    const i = this.sessions.findIndex((x) => x.session_id === s.session_id);
    if (s.status === "closed") {
      if (this.loading) this.closedDuringLoad.add(s.session_id);
      if (i === -1) return;
      this.sessions = this.sessions.toSpliced(i, 1);
      if (this.activeId === s.session_id) {
        // The right neighbour now sits at i; otherwise take the left one.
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

  private async create() {
    try {
      this.activeId = await newSession();
    } catch (err) {
      if (isAppClosing(err)) return;
      await showError("새 세션을 시작할 수 없습니다", message(err));
    }
  }

  private async close(e: Event, sessionId: string) {
    e.stopPropagation();
    try {
      await closeSession(sessionId);
    } catch (err) {
      if (isAppClosing(err)) return;
      await showError("세션을 닫을 수 없습니다", message(err));
    }
  }

  private onTabKeydown(e: KeyboardEvent, sessionId: string) {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      this.activeId = sessionId;
    }
  }

  override render() {
    return html`
      <div class="titlebar">Metamong</div>
      <div class="tabs">
        <div role="tablist" aria-label="세션">
          ${repeat(
            this.sessions,
            (s) => s.session_id,
            (s) => this.renderTab(s),
          )}
        </div>
        <button type="button" @click=${this.create}>새 세션</button>
      </div>
      <div class="main">
        ${this.renderStatus()}
        ${repeat(
          this.sessions,
          (s) => s.session_id,
          (s) =>
            html`<metamong-session
              role="tabpanel"
              .info=${s}
              ?active=${s.session_id === this.activeId}
              ?hidden=${s.session_id !== this.activeId}
            ></metamong-session>`,
        )}
      </div>
    `;
  }

  private renderTab(s: SessionInfo) {
    const selected = s.session_id === this.activeId;
    const status = s.status === "closed" ? "" : statusLabel[s.status];
    return html`<div
      role="tab"
      data-session=${s.session_id}
      aria-selected=${selected ? "true" : "false"}
      tabindex=${selected ? 0 : -1}
      @click=${() => (this.activeId = s.session_id)}
      @keydown=${(e: KeyboardEvent) => this.onTabKeydown(e, s.session_id)}
    >
      <span class="title">${s.title}</span>
      <span class="status ${s.status}">${status}</span>
      <button
        type="button"
        aria-label="세션 닫기"
        @click=${(e: Event) => this.close(e, s.session_id)}
      >
        ×
      </button>
    </div>`;
  }

  private renderStatus() {
    if (this.loadError) {
      return html`<p class="error">세션 목록을 불러오지 못했습니다: ${this.loadError}</p>`;
    }
    if (this.loading) {
      return html`<p class="empty">Loading…</p>`;
    }
    if (this.sessions.length === 0) {
      return html`<p class="empty">열린 세션이 없습니다. "새 세션"을 눌러 시작하세요.</p>`;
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
