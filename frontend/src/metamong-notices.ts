import { msg } from "@lit/localize";
import { LitElement, css, html, type PropertyValues } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { noticeText, type Notice } from "./notices";
import { controls } from "./styles";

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

  static override styles = [
    controls,
    css`
      :host {
        display: contents;
      }
      .bell {
        position: relative;
      }
      .badge {
        position: absolute;
        top: -2px;
        right: -4px;
        min-width: 16px;
        height: 16px;
        padding: 0 4px;
        font-size: 10px;
        line-height: 16px;
        color: var(--mm-text);
        background: var(--mm-danger);
        border-radius: 8px;
        box-sizing: border-box;
      }
      .list,
      .toasts {
        position: fixed;
        right: 12px;
        z-index: 10;
        color: var(--mm-text);
        user-select: text;
      }
      .list {
        top: 46px;
        display: flex;
        flex-direction: column;
        width: 340px;
        max-height: 60vh;
        background: var(--mm-surface);
        border: 1px solid var(--mm-border-strong);
        border-radius: var(--mm-radius);
      }
      .list-head {
        display: flex;
        align-items: center;
        padding: 8px 8px 8px 12px;
        font-weight: 600;
        border-bottom: 1px solid var(--mm-border);
      }
      .items {
        overflow-y: auto;
      }
      .empty {
        padding: 16px 12px;
        color: var(--mm-muted);
      }
      .toasts {
        top: 58px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        width: 320px;
      }
      .item,
      .toast {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 10px 12px;
      }
      .item + .item {
        border-top: 1px solid var(--mm-border);
      }
      .toast {
        background: var(--mm-raised);
        border: 1px solid var(--mm-border-strong);
        border-radius: var(--mm-radius);
      }
      .row {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .session {
        font-size: 12px;
        color: var(--mm-muted);
      }
      ul {
        margin: 0;
        padding-left: 18px;
        font-size: 12px;
      }
      .actions {
        justify-content: flex-end;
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
        title=${msg("Notifications")}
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
            ? html`<div class="empty">${msg("No notifications")}</div>`
            : repeat(
                this.notices,
                (n) => n.id,
                (n) =>
                  html`<div class="item">
                    ${this.renderNotice(n)}
                    <div class="row actions">
                      ${this.renderGoTo(n)}
                      <button type="button" @click=${() => this.ask("notice-confirm", n.id)}>
                        ${msg("Dismiss")}
                      </button>
                    </div>
                  </div>`,
              )
        }
      </div>
    </div>`;
  }

  /** Text only: lines can hold file paths from the agent's folder. */
  private renderNotice(n: Notice) {
    return html`<span class="session">${n.sessionTitle || msg("New session")}</span>
      <span>${noticeText(n)}</span>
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
