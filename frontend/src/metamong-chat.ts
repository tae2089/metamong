import { LitElement, css, html } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { controls } from "./styles";
import {
  listMessages,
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
    loadError: { state: true },
  };

  /** The session this view belongs to. Set before connecting. */
  declare sessionId: string;
  declare status: SessionStatus;
  declare messages: ChatMessage[];
  declare draft: string;
  declare sendError: string;
  declare sending: boolean;
  /** Why the current conversation could not be loaded; empty otherwise. */
  declare loadError: string;
  private unsubscribe?: () => void;
  /** Counts loads so only the latest one applies its result. */
  private loadSeq = 0;
  /** True when a replace batch arrived during the latest load. */
  private replacedDuringLoad = false;

  static override styles = [
    controls,
    css`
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
        background: var(--mm-warn-bg);
        color: var(--mm-warn);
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
        border-radius: var(--mm-radius);
        max-width: 85%;
      }
      li.user {
        justify-self: end;
        background: var(--mm-accent-soft);
      }
      li.assistant {
        justify-self: start;
        background: var(--mm-surface);
      }
      li.tool {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        font-size: 12px;
        color: var(--mm-muted);
        padding: 0 12px;
        background: transparent;
      }
      li.tool::before {
        content: "⚙ ";
      }
      li.tool.failed {
        color: var(--mm-danger);
      }
      form {
        display: grid;
        gap: 4px;
        padding: 8px 12px 12px;
      }
      textarea {
        resize: none;
        min-height: 40px;
        font: inherit;
        color: inherit;
        background: var(--mm-surface);
        border: 1px solid var(--mm-border-strong);
        border-radius: var(--mm-radius);
        padding: 10px 12px;
      }
      textarea:focus {
        outline: none;
        border-color: var(--mm-accent);
      }
      .error {
        color: var(--mm-danger);
        font-size: 12px;
      }
      .load {
        margin: 0;
        padding: 8px 16px;
      }
    `,
  ];

  constructor() {
    super();
    this.sessionId = "";
    this.status = "idle";
    this.messages = [];
    this.draft = "";
    this.sendError = "";
    this.sending = false;
    this.loadError = "";
  }

  override connectedCallback() {
    super.connectedCallback();
    this.unsubscribe = onChatMessages((sessionId, batch) => {
      if (sessionId === this.sessionId) this.apply(batch);
    });
    void this.load();
  }

  override disconnectedCallback() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    super.disconnectedCallback();
  }

  /**
   * Loads the current conversation (spec §4.6). Batches that arrive during
   * the load are newer than the loaded list.
   */
  private async load() {
    const seq = ++this.loadSeq;
    this.replacedDuringLoad = false;
    let list: ChatMessage[];
    try {
      list = await listMessages(this.sessionId);
    } catch (err) {
      if (seq !== this.loadSeq || !this.isConnected) return;
      this.loadError = err instanceof Error ? err.message : String(err);
      return;
    }
    if (seq !== this.loadSeq || !this.isConnected) return;
    this.loadError = "";
    if (this.replacedDuringLoad) return;
    // The list keeps its order. Messages that only arrived by batch go after it.
    const seen = new Map(this.messages.map((m) => [m.id, m]));
    const ids = new Set(list.map((m) => m.id));
    this.messages = [
      ...list.map((m) => seen.get(m.id) ?? m),
      ...this.messages.filter((m) => !ids.has(m.id)),
    ];
  }

  private apply(batch: ChatBatch) {
    if (batch.replace) {
      this.replacedDuringLoad = true;
      // The whole conversation arrived, so nothing is missing any more.
      this.loadError = "";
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
      <!-- One element in the first grid row so the list stays in the 1fr row. -->
      <div>
        ${
          this.status === "blocked"
            ? html`<div class="blocked" role="status">
                <span>터미널에서 확인이 필요합니다</span>
                <button type="button" @click=${this.showTerminal}>터미널로 이동</button>
              </div>`
            : null
        }
        ${
          this.loadError
            ? html`<p class="error load" role="alert">
                대화를 불러오지 못했습니다. 앞 메시지가 빠졌을 수 있습니다: ${this.loadError}
              </p>`
            : null
        }
      </div>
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
      // One line: the list keeps white-space, so no template whitespace inside.
      const cls = m.is_error ? "tool failed" : "tool";
      const line = toolLabel(m.tool_name) + (m.is_error ? " (실패)" : "");
      return html`<li data-message class=${cls}>${line}</li>`;
    }
    return html`<li data-message class=${m.role}>${m.text}</li>`;
  }
}

/** Metamong's own tools, named by what they do (docs/frontend.md §1). */
const ownTools = new Map([
  ["mcp__metamong__render_ui", "화면 그리기"],
  ["mcp__metamong__request_input", "입력 요청"],
]);

/** The name a tool message shows: a meaning for Metamong tools, the bare tool for other MCP tools. */
function toolLabel(name: string): string {
  const own = ownTools.get(name);
  if (own) return own;
  const mcp = /^mcp__.+?__(.+)$/.exec(name);
  return mcp?.[1] ?? name;
}

customElements.define("metamong-chat", MetamongChat);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-chat": MetamongChat;
  }
}
