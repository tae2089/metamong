import { LitElement, css, html } from "lit";
import { repeat } from "lit/directives/repeat.js";
import {
  onChatMessages,
  sendMessage,
  type ChatBatch,
  type ChatMessage,
  type SessionStatus,
} from "./wails";

/**
 * Conversation view of one session (spec §4.6). Messages come from the
 * transcript; known ids update in place, new ids append. Text is drawn as text.
 */
export class MetamongChat extends LitElement {
  static override properties = {
    sessionId: { attribute: false },
    status: { attribute: false },
    messages: { state: true },
    draft: { state: true },
    sendError: { state: true },
    sending: { state: true },
  };

  /** The session this view belongs to. Set before connecting. */
  declare sessionId: string;
  declare status: SessionStatus;
  declare messages: ChatMessage[];
  declare draft: string;
  declare sendError: string;
  declare sending: boolean;
  private unsubscribe?: () => void;

  static override styles = css`
    :host {
      display: grid;
      grid-template-rows: auto 1fr auto;
      min-height: 0;
      height: 100%;
    }
    .blocked {
      display: flex;
      gap: 8px;
      align-items: center;
      padding: 8px 16px;
      background: #3a2f12;
      color: #ffd98a;
    }
    ol {
      list-style: none;
      margin: 0;
      padding: 16px;
      overflow-y: auto;
      display: grid;
      gap: 8px;
      align-content: start;
    }
    li {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      padding: 8px 12px;
      border-radius: 8px;
      max-width: 80%;
    }
    li.user {
      justify-self: end;
      background: #24304d;
    }
    li.assistant {
      justify-self: start;
      background: #1a1d29;
    }
    li.tool {
      font-size: 12px;
      opacity: 0.7;
      background: transparent;
      border: 1px solid #2a2d3a;
    }
    li.tool.failed {
      color: #ff8a8a;
      opacity: 1;
    }
    form {
      display: grid;
      gap: 4px;
      padding: 12px 16px;
      border-top: 1px solid #2a2d3a;
    }
    textarea {
      resize: none;
      min-height: 40px;
      font: inherit;
      color: inherit;
      background: #11131c;
      border: 1px solid #2a2d3a;
      border-radius: 6px;
      padding: 8px;
    }
    .error {
      color: #ff8a8a;
      font-size: 12px;
    }
  `;

  constructor() {
    super();
    this.sessionId = "";
    this.status = "idle";
    this.messages = [];
    this.draft = "";
    this.sendError = "";
    this.sending = false;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.unsubscribe = onChatMessages((sessionId, batch) => {
      if (sessionId === this.sessionId) this.apply(batch);
    });
  }

  override disconnectedCallback() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    super.disconnectedCallback();
  }

  private apply(batch: ChatBatch) {
    if (batch.replace) {
      this.messages = [...batch.messages];
      return;
    }
    const next = [...this.messages];
    for (const m of batch.messages) {
      const i = next.findIndex((x) => x.id === m.id);
      if (i === -1) next.push(m);
      else next[i] = m;
    }
    this.messages = next;
  }

  private onInput(e: Event) {
    this.draft = (e.target as HTMLTextAreaElement).value;
  }

  private onKeydown(e: KeyboardEvent) {
    // Enter during IME composition confirms the composed text (Korean input).
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    void this.send();
  }

  private onSubmit(e: Event) {
    e.preventDefault();
    void this.send();
  }

  private async send() {
    const text = this.draft;
    if (this.sending || text.trim() === "") return;
    this.sending = true;
    this.sendError = "";
    try {
      await sendMessage(this.sessionId, text);
      // Keep anything typed while the send was in flight.
      if (this.draft === text) this.draft = "";
    } catch (err) {
      this.sendError = err instanceof Error ? err.message : String(err);
    } finally {
      this.sending = false;
    }
  }

  private showTerminal() {
    this.dispatchEvent(new CustomEvent("show-terminal", { bubbles: true, composed: true }));
  }

  override render() {
    return html`
      ${
        this.status === "blocked"
          ? html`<div class="blocked" role="status">
              <span>터미널에서 확인이 필요합니다</span>
              <button type="button" @click=${this.showTerminal}>터미널로 이동</button>
            </div>`
          : // Keeps the first grid row filled so the list stays in the 1fr row.
            html`<div></div>`
      }
      <ol>
        ${repeat(
          this.messages,
          (m) => m.id,
          (m) => this.renderMessage(m),
        )}
      </ol>
      <form @submit=${this.onSubmit}>
        <textarea
          aria-label="메시지"
          placeholder="메시지를 입력하세요 (Shift+Enter 줄바꿈)"
          .value=${this.draft}
          @input=${this.onInput}
          @keydown=${this.onKeydown}
        ></textarea>
        ${this.sendError ? html`<span class="error" role="alert">${this.sendError}</span>` : null}
      </form>
    `;
  }

  private renderMessage(m: ChatMessage) {
    if (m.kind === "tool") {
      return html`<li data-message class="tool ${m.is_error ? "failed" : ""}">
        도구: ${m.tool_name}${m.is_error ? " (실패)" : ""}
      </li>`;
    }
    return html`<li data-message class=${m.role}>${m.text}</li>`;
  }
}

customElements.define("metamong-chat", MetamongChat);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-chat": MetamongChat;
  }
}
