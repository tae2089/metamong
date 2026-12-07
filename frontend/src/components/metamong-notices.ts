import { msg } from "@lit/localize";
import { LitElement, css, html, type PropertyValues } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { noticeText, type Notice } from "../lib/notices";
import { controls } from "../lib/styles";
import { TooltipController, tooltipStyles } from "./tooltip";

/** How long a new notice stays as a toast, in ms (docs/frontend.md). */
const toastMs = 6000;

/**
 * The title bar bell, its notice list and the top-right toasts. The app owns
 * the notices; this element asks for changes with events:
 * `notice-confirm` (detail: notice id), `notice-confirm-all` and
 * `notice-open` (detail: session id).
 */
export class MetamongNotices extends LitElement {
  static override properties = {
    notices: { attribute: false },
    sessionIds: { attribute: false },
    open: { state: true },
    toastIds: { state: true },
  };

  /** Notices not yet confirmed, newest first. */
  declare notices: Notice[];
  /** Sessions in the app's list; a notice of another session has no way to it. */
  declare sessionIds: string[];
  declare open: boolean;
  declare toastIds: string[];

  /** Notice ids seen so far; null until the first notices arrive. */
  private known: Set<string> | null = null;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly tooltip = new TooltipController(this);

  static override styles = [
    controls,
    tooltipStyles,
    css`
      :host {
        display: contents;
      }
      .bell {
        position: relative;
        width: 28px;
        height: 28px;
        border-radius: 6px;
        border: 1px solid transparent;
        color: #9aa0a6;
        flex-shrink: 0;
      }
      .bell:hover {
        background: rgba(255, 255, 255, 0.08);
        color: #e8eaed;
      }
      .bell[aria-expanded="true"] {
        background: rgba(255, 255, 255, 0.12);
        border-color: rgba(255, 255, 255, 0.14);
        color: #e8eaed;
      }
      .badge {
        position: absolute;
        top: -2px;
        right: -3px;
        min-width: 15px;
        height: 15px;
        padding: 0 4px;
        font-size: 10px;
        font-weight: 600;
        line-height: 15px;
        color: #fff;
        background: var(--mm-danger);
        border-radius: 999px;
        box-sizing: border-box;
      }
      .list,
      .toasts {
        position: fixed;
        right: 14px;
        z-index: 60;
        color: var(--mm-text);
        user-select: text;
      }
      .list {
        top: 52px;
        display: flex;
        flex-direction: column;
        width: min(380px, calc(100vw - 28px));
        max-height: 70vh;
        background: #1c1e24;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 12px;
        box-shadow: 0 14px 40px rgba(0, 0, 0, 0.55);
        overflow: hidden;
      }
      .list-head {
        display: flex;
        align-items: center;
        padding: 12px 14px;
        font-size: 14px;
        font-weight: 600;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      }
      .list-head button {
        font-size: 12px;
        color: var(--mm-muted);
        padding: 4px 8px;
      }
      .list-head button:hover:not(:disabled) {
        color: var(--mm-text);
      }
      .list-head button:disabled {
        opacity: 0.4;
        cursor: default;
      }
      .items {
        overflow-y: auto;
      }
      .empty {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 10px;
        padding: 36px 20px;
        color: var(--mm-muted);
        font-size: 13px;
      }
      .empty svg {
        opacity: 0.45;
      }
      .toasts {
        top: 62px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        width: 340px;
      }
      .item {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 12px 14px;
        transition: background 120ms ease;
      }
      .item:hover {
        background: rgba(255, 255, 255, 0.04);
      }
      .item + .item {
        border-top: 1px solid rgba(255, 255, 255, 0.06);
      }
      .unread-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--mm-accent);
        margin-top: 13px;
        flex-shrink: 0;
      }
      .avatar {
        width: 32px;
        height: 32px;
        border-radius: 50%;
        background: rgba(76, 141, 255, 0.18);
        border: 1px solid rgba(76, 141, 255, 0.32);
        color: #93c5fd;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 13px;
        font-weight: 600;
        flex-shrink: 0;
      }
      .item-content {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .notice-msg {
        font-size: 13px;
        line-height: 1.4;
        color: var(--mm-text);
        overflow-wrap: anywhere;
      }
      .toast {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 12px 14px;
        background: #1c1e24;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 10px;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
      }
      .row {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .session {
        font-size: 12px;
        color: var(--mm-muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      ul {
        margin: 2px 0 0;
        padding-left: 16px;
        font-size: 12px;
        color: var(--mm-muted);
      }
      .actions {
        margin-top: 4px;
        justify-content: flex-end;
      }
      .actions button {
        font-size: 11.5px;
        padding: 3px 8px;
        background: rgba(255, 255, 255, 0.06);
        border-color: rgba(255, 255, 255, 0.08);
      }
      .actions button:hover {
        background: rgba(255, 255, 255, 0.12);
      }
      .spacer {
        flex: 1;
      }
    `,
  ];

  constructor() {
    super();
    this.notices = [];
    this.sessionIds = [];
    this.open = false;
    this.toastIds = [];
  }

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("keydown", this.onKeydown);
    window.addEventListener("pointerdown", this.onPointerdown);
  }

  override disconnectedCallback() {
    window.removeEventListener("keydown", this.onKeydown);
    window.removeEventListener("pointerdown", this.onPointerdown);
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.toastIds = [];
    super.disconnectedCallback();
  }

  /** New notices become toasts; the ones it starts with do not. */
  override willUpdate(changed: PropertyValues<this>) {
    if (!changed.has("notices")) return;
    const ids = new Set(this.notices.map((n) => n.id));
    if (this.known === null) {
      this.known = ids;
      return;
    }
    const fresh = this.notices.filter((n) => !this.known?.has(n.id)).map((n) => n.id);
    for (const id of ids) this.known.add(id);
    for (const id of fresh) {
      this.timers.set(
        id,
        setTimeout(() => this.hideToast(id), toastMs),
      );
    }
    // A confirmed notice takes its toast and timer with it.
    for (const [id, t] of this.timers) {
      if (ids.has(id)) continue;
      clearTimeout(t);
      this.timers.delete(id);
    }
    this.toastIds = [...fresh, ...this.toastIds].filter((id) => ids.has(id));
  }

  private hideToast(id: string) {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.toastIds = this.toastIds.filter((x) => x !== id);
  }

  private onKeydown = (ev: KeyboardEvent) => {
    if (this.open && ev.key === "Escape") this.open = false;
  };

  private onPointerdown = (ev: PointerEvent) => {
    if (this.open && !ev.composedPath().includes(this)) this.open = false;
  };

  private ask(name: string, detail?: string) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }

  private goTo(n: Notice) {
    this.open = false;
    this.ask("notice-open", n.sessionId);
  }

  override render() {
    const count = this.notices.length;
    const toasts = this.toastIds
      .map((id) => this.notices.find((n) => n.id === id))
      .filter((n) => n !== undefined);
    return html`
      <button
        type="button"
        class="icon bell"
        aria-label=${msg("Notifications")}
        data-tooltip=${msg("Notifications")}
        aria-expanded=${this.open ? "true" : "false"}
        @click=${() => (this.open = !this.open)}
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3">
          <path d="M4 11V7a4 4 0 0 1 8 0v4l1.5 1.5h-11zM6.5 14a1.5 1.5 0 0 0 3 0" />
        </svg>
        ${count > 0 ? html`<span class="badge">${count}</span>` : null}
      </button>
      ${this.open ? this.renderList() : null}
      ${
        toasts.length > 0
          ? html`<div class="toasts" @mousedown=${stop} @dblclick=${stop}>
              ${repeat(
                toasts,
                (n) => n.id,
                (n) =>
                  html`<div class="toast" role="status">
                    ${this.renderNotice(n)}
                    <div class="row actions">
                      ${this.renderGoTo(n)}
                      <button
                        type="button"
                        aria-label=${msg("Hide notification")}
                        @click=${() => this.hideToast(n.id)}
                      >
                        ${msg("Close")}
                      </button>
                    </div>
                  </div>`,
              )}
            </div>`
          : null
      }
      ${this.tooltip.render()}
    `;
  }

  private renderList() {
    return html`<div
      class="list"
      role="dialog"
      aria-label=${msg("Notification list")}
      @mousedown=${stop}
      @dblclick=${stop}
    >
      <div class="list-head">
        <span>${msg("Notifications")}</span>
        <span class="spacer"></span>
        <button
          type="button"
          ?disabled=${this.notices.length === 0}
          @click=${() => this.ask("notice-confirm-all")}
        >
          ${msg("Dismiss all")}
        </button>
      </div>
      <div class="items">
        ${
          this.notices.length === 0
            ? html`<div class="empty">
                <svg
                  viewBox="0 0 16 16"
                  width="28"
                  height="28"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.3"
                  aria-hidden="true"
                >
                  <path d="M4 11V7a4 4 0 0 1 8 0v4l1.5 1.5h-11zM6.5 14a1.5 1.5 0 0 0 3 0" />
                </svg>
                <span>${msg("No notifications")}</span>
              </div>`
            : repeat(
                this.notices,
                (n) => n.id,
                (n) => html`
                  <div class="item">
                    <span class="unread-dot" aria-hidden="true"></span>
                    <span class="avatar" aria-hidden="true"
                      >${avatarLabel(n.sessionTitle || msg("New session"))}</span
                    >
                    <div class="item-content">
                      ${this.renderNotice(n)}
                      <div class="row actions">
                        ${this.renderGoTo(n)}
                        <button type="button" @click=${() => this.ask("notice-confirm", n.id)}>
                          ${msg("Dismiss")}
                        </button>
                      </div>
                    </div>
                  </div>
                `,
              )
        }
      </div>
    </div>`;
  }

  /** Text only: lines can hold file paths from the agent's folder. */
  private renderNotice(n: Notice) {
    return html`<span class="notice-msg">${noticeText(n)}</span>
      <span class="session">${n.sessionTitle || msg("New session")}</span>
      ${
        n.lines.length > 0
          ? html`<ul>
              ${n.lines.map((l) => html`<li>${l}</li>`)}
            </ul>`
          : null
      }`;
  }

  private renderGoTo(n: Notice) {
    if (!this.sessionIds.includes(n.sessionId)) return null;
    return html`<button type="button" @click=${() => this.goTo(n)}>
      ${msg("Go to session")}
    </button>`;
  }
}

/** First visible character of a session title for the circular avatar badge. */
function avatarLabel(title: string): string {
  const first = [...title.trim()][0];
  return first ? first.toUpperCase() : "M";
}

/** Presses inside the list and toasts must not start a window drag. */
function stop(ev: Event) {
  ev.stopPropagation();
}

customElements.define("metamong-notices", MetamongNotices);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-notices": MetamongNotices;
  }
}
