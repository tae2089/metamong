import { msg, str } from "@lit/localize";
import { LitElement, css, html, type PropertyValues } from "lit";
import { errorText } from "./errors";
import "./metamong-usage-ring";
import { controls } from "./styles";
import {
  changeModel,
  changePermissionMode,
  clearSession,
  compactSession,
  confirmConversationClear,
  forkSession,
  interruptSession,
  listAvailableModels,
  listCommandCatalog,
  listForkMessages,
  listMessages,
  listPermissions,
  onChatMessages,
  onPermissionsChanged,
  resolvePermission,
  saveAttachment,
  searchSessionFiles,
  sendMessage,
  steerSession,
  type ChatMessage,
  type ComposerCommand,
  type ForkMessage,
  type ModelOption,
  type PermissionRequest,
  type SessionInfo,
  type SessionStatus,
  type ToolCallItem,
} from "./wails";

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const PERMISSION_MODES = ["auto", "manual", "plan"] as const;

export class MetamongChat extends LitElement {
  static override properties = {
    sessionId: { attribute: false },
    session: { attribute: false },
    status: { attribute: false },
    enabledModels: { attribute: false },
    messages: { state: true },
    permissions: { state: true },
    models: { state: true },
    commands: { state: true },
    forkCandidates: { state: true },
    draft: { state: true },
    attachments: { state: true },
    sending: { state: true },
    error: { state: true },
    showModelMenu: { state: true },
    showForkMenu: { state: true },
    mentionFiles: { state: true },
    denyReasons: { state: true },
  };

  declare sessionId: string;
  declare session?: SessionInfo;
  declare status: SessionStatus;
  declare enabledModels: string[];

  declare private messages: ChatMessage[];
  declare private permissions: PermissionRequest[];
  declare private models: ModelOption[];
  declare private commands: ComposerCommand[];
  declare private forkCandidates: ForkMessage[];
  declare private draft: string;
  declare private attachments: { name: string; path: string }[];
  declare private sending: boolean;
  declare private error: string;
  declare private showModelMenu: boolean;
  declare private showForkMenu: boolean;
  declare private mentionFiles: string[];
  declare private denyReasons: Record<string, string>;

  private offChat?: () => void;
  private offPerms?: () => void;

  constructor() {
    super();
    this.sessionId = "";
    this.status = "idle";
    this.enabledModels = [];
    this.messages = [];
    this.permissions = [];
    this.models = [];
    this.commands = [];
    this.forkCandidates = [];
    this.draft = "";
    this.attachments = [];
    this.sending = false;
    this.error = "";
    this.showModelMenu = false;
    this.showForkMenu = false;
    this.mentionFiles = [];
    this.denyReasons = {};
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.offChat = onChatMessages((sid, batch) => {
      if (sid !== this.sessionId) return;
      this.messages = batch.replace ? batch.messages : [...this.messages, ...batch.messages];
      this.scrollToBottom();
    });
    this.offPerms = onPermissionsChanged((sid) => {
      if (sid !== this.sessionId) return;
      void this.refreshPermissions();
    });
    if (this.sessionId) {
      void this.loadSessionData();
    }
  }

  override disconnectedCallback(): void {
    this.offChat?.();
    this.offPerms?.();
    super.disconnectedCallback();
  }

  protected override updated(changed: PropertyValues): void {
    if (changed.has("sessionId") && this.sessionId) {
      this.messages = [];
      this.permissions = [];
      this.error = "";
      this.showModelMenu = false;
      this.showForkMenu = false;
      void this.loadSessionData();
    }
  }

  private async loadSessionData(): Promise<void> {
    const sid = this.sessionId;
    if (!sid) return;
    try {
      const [msgs, perms] = await Promise.all([listMessages(sid), listPermissions(sid)]);
      if (this.sessionId !== sid) return;
      this.messages = msgs;
      this.permissions = perms;
      this.scrollToBottom();
    } catch (err) {
      if (this.sessionId === sid) {
        this.error = errorText(err);
      }
    }
    if (this.status !== "exited" && this.status !== "closed") {
      void this.refreshCatalogs(sid);
    }
  }

  private async refreshCatalogs(sid: string): Promise<void> {
    try {
      const [models, cmds] = await Promise.all([
        listAvailableModels(sid).catch(() => []),
        listCommandCatalog(sid).catch(() => []),
      ]);
      if (this.sessionId !== sid) return;
      this.models = models;
      this.commands = cmds;
    } catch {
      // Non-fatal: model/command pickers stay empty until available.
    }
  }

  private async refreshPermissions(): Promise<void> {
    const sid = this.sessionId;
    if (!sid) return;
    try {
      const perms = await listPermissions(sid);
      if (this.sessionId === sid) {
        this.permissions = perms;
      }
    } catch {
      // ignore
    }
  }

  private scrollToBottom(): void {
    void this.updateComplete.then(() => {
      const el = this.renderRoot.querySelector(".messages");
      if (el) el.scrollTop = el.scrollHeight;
    });
  }

  private async handleSend(mode: "send" | "steer" = "send"): Promise<void> {
    const raw = this.draft.trim();
    if (!raw && this.attachments.length === 0) return;
    if (this.status === "closed") return;

    this.error = "";
    this.mentionFiles = [];

    if (raw === "/clear") {
      this.draft = "";
      if (await confirmConversationClear()) {
        await this.runAction(() => clearSession(this.sessionId));
      }
      return;
    }
    if (raw === "/compact" || raw.startsWith("/compact ")) {
      const instr = raw.slice("/compact".length).trim();
      this.draft = "";
      await this.runAction(() => compactSession(this.sessionId, instr));
      return;
    }
    if (raw === "/fork") {
      this.draft = "";
      await this.openForkMenu();
      return;
    }

    let text = raw;
    if (this.attachments.length > 0) {
      const lines = this.attachments.map((a) => a.path).join("\n");
      text = text ? `${text}\n\nAttached files:\n${lines}` : `Attached files:\n${lines}`;
    }

    const prevDraft = this.draft;
    const prevAttachments = this.attachments;
    this.draft = "";
    this.attachments = [];
    this.sending = true;
    try {
      if (mode === "steer" && this.status === "working") {
        await steerSession(this.sessionId, text);
      } else {
        await sendMessage(this.sessionId, text);
      }
    } catch (err) {
      this.draft = prevDraft;
      this.attachments = prevAttachments;
      this.error = errorText(err);
    } finally {
      this.sending = false;
    }
  }

  private async runAction(fn: () => Promise<unknown>): Promise<void> {
    this.error = "";
    try {
      await fn();
    } catch (err) {
      this.error = errorText(err);
    }
  }

  private async openForkMenu(): Promise<void> {
    this.showForkMenu = !this.showForkMenu;
    if (!this.showForkMenu) return;
    try {
      this.forkCandidates = await listForkMessages(this.sessionId);
    } catch (err) {
      this.error = errorText(err);
      this.showForkMenu = false;
    }
  }

  private async handleFork(entryId: string): Promise<void> {
    this.showForkMenu = false;
    await this.runAction(async () => {
      const restored = await forkSession(this.sessionId, entryId);
      if (restored) this.draft = restored;
    });
  }

  private async handleSelectModel(provider: string, modelId: string): Promise<void> {
    const level = this.session?.thinking_level ?? "";
    await this.runAction(() => changeModel(this.sessionId, provider, modelId, level));
  }

  private async handleSelectThinking(level: string): Promise<void> {
    const provider = this.session?.provider ?? "";
    const modelId = this.session?.model_id ?? "";
    await this.runAction(() => changeModel(this.sessionId, provider, modelId, level));
  }

  private async handleSelectPermissionMode(mode: string): Promise<void> {
    await this.runAction(() => changePermissionMode(this.sessionId, mode));
  }

  private async handlePermission(req: PermissionRequest, decision: string): Promise<void> {
    const reason = decision === "deny" ? (this.denyReasons[req.id] ?? "").trim() : "";
    await this.runAction(() => resolvePermission(this.sessionId, req.id, decision, reason));
    await this.refreshPermissions();
  }

  private async handleInput(e: Event): Promise<void> {
    const target = e.target as HTMLTextAreaElement;
    this.draft = target.value;
    const match = /(?:^|\s)@([a-zA-Z0-9_./-]*)$/.exec(this.draft);
    if (match && this.status !== "exited") {
      try {
        this.mentionFiles = await searchSessionFiles(this.sessionId, match[1]);
      } catch {
        this.mentionFiles = [];
      }
    } else {
      this.mentionFiles = [];
    }
  }

  private insertMention(file: string): void {
    this.draft = this.draft.replace(/@[a-zA-Z0-9_./-]*$/, `@${file} `);
    this.mentionFiles = [];
  }

  private async handleFiles(files: FileList | null): Promise<void> {
    if (!files || files.length === 0) return;
    for (const file of Array.from(files)) {
      try {
        const savedPath = await saveAttachment(this.sessionId, file);
        this.attachments = [...this.attachments, { name: file.name, path: savedPath }];
      } catch (err) {
        this.error = errorText(err);
      }
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void this.handleSend("send");
    }
  }

  private renderTool(t: ToolCallItem) {
    return html`
      <details class="tool ${t.is_error ? "tool-err" : ""}">
        <summary>
          <span class="tool-dot ${t.running ? "running" : ""}"></span>
          <span class="tool-name">${t.name}</span>
          ${t.args ? html`<span class="tool-args">${t.args}</span>` : ""}
          ${t.duration_ms ? html`<span class="tool-dur">${t.duration_ms}ms</span>` : ""}
        </summary>
        ${t.output ? html`<pre class="tool-out">${t.output}</pre>` : ""}
      </details>
    `;
  }

  private renderMessage(m: ChatMessage) {
    if (m.compacted) {
      return html`<div class="compact-divider">${msg("Conversation compacted")}</div>`;
    }
    return html`
      <article class="msg msg-${m.role} ${m.is_error ? "msg-err" : ""}">
        ${
          m.thinking
            ? html`
                <details class="thinking">
                  <summary>${msg("Thinking")}</summary>
                  <pre>${m.thinking}</pre>
                </details>
              `
            : ""
        }
        ${
          m.tools && m.tools.length > 0
            ? html`<div class="tools">${m.tools.map((t) => this.renderTool(t))}</div>`
            : ""
        }
        ${m.text ? html`<div class="msg-text">${m.text}</div>` : ""}
        ${m.streaming ? html`<span class="stream-cursor" aria-label=${msg("Streaming")}></span>` : ""}
      </article>
    `;
  }

  private renderPermissions() {
    if (this.permissions.length === 0) return "";
    return html`
      <div class="permissions">
        ${this.permissions.map(
          (p) => html`
            <div class="perm-card">
              <div class="perm-title">${p.title || p.tool || msg("Permission required")}</div>
              ${p.detail ? html`<pre class="perm-detail">${p.detail}</pre>` : ""}
              <input
                class="perm-reason"
                type="text"
                placeholder=${msg("Optional deny reason")}
                .value=${this.denyReasons[p.id] ?? ""}
                @input=${(e: Event) => {
                  this.denyReasons = {
                    ...this.denyReasons,
                    [p.id]: (e.target as HTMLInputElement).value,
                  };
                }}
              />
              <div class="perm-actions">
                <button class="btn-primary" @click=${() => void this.handlePermission(p, "allow")}>
                  ${msg("Allow once")}
                </button>
                <button @click=${() => void this.handlePermission(p, "allow_session")}>
                  ${msg("Allow for session")}
                </button>
                <button class="btn-danger" @click=${() => void this.handlePermission(p, "deny")}>
                  ${msg("Deny")}
                </button>
              </div>
            </div>
          `,
        )}
      </div>
    `;
  }

  private visibleModels(): ModelOption[] {
    const allowed = this.enabledModels ?? [];
    if (allowed.length === 0) return this.models;
    const allowSet = new Set(allowed);
    const curProvider = this.session?.provider ?? "";
    const curModel = this.session?.model_id ?? "";
    const filtered = this.models.filter(
      (m) =>
        allowSet.has(`${m.provider}/${m.id}`) || (m.provider === curProvider && m.id === curModel),
    );
    return filtered.length > 0 ? filtered : this.models;
  }

  private renderModelPanel() {
    if (!this.showModelMenu) return "";
    const curProvider = this.session?.provider ?? "";
    const curModel = this.session?.model_id ?? "";
    const curThinking = this.session?.thinking_level ?? "medium";
    const curPerm = this.session?.permission_mode ?? "auto";
    const modelOptions = this.visibleModels();

    return html`
      <div class="popover">
        <div class="pop-section">
          <div class="pop-label">${msg("Model")}</div>
          <select
            aria-label=${msg("Model")}
            @change=${(e: Event) => {
              const val = (e.target as HTMLSelectElement).value;
              const idx = val.indexOf("/");
              if (idx > 0) {
                void this.handleSelectModel(val.slice(0, idx), val.slice(idx + 1));
              }
            }}
          >
            ${
              modelOptions.length === 0
                ? html`<option value="${curProvider}/${curModel}">
                    ${this.session?.model_name || curModel || msg("Default")}
                  </option>`
                : modelOptions.map(
                    (m) => html`
                      <option
                        value="${m.provider}/${m.id}"
                        ?selected=${m.provider === curProvider && m.id === curModel}
                      >
                        ${m.provider} / ${m.name || m.id}
                      </option>
                    `,
                  )
            }
          </select>
        </div>
        <div class="pop-section">
          <div class="pop-label">${msg("Thinking")}</div>
          <div class="chip-row">
            ${THINKING_LEVELS.map(
              (lvl) => html`
                <button
                  class="chip ${curThinking === lvl ? "active" : ""}"
                  @click=${() => void this.handleSelectThinking(lvl)}
                >
                  ${lvl}
                </button>
              `,
            )}
          </div>
        </div>
        <div class="pop-section">
          <div class="pop-label">${msg("Permission mode")}</div>
          <div class="chip-row">
            ${PERMISSION_MODES.map(
              (mode) => html`
                <button
                  class="chip ${curPerm === mode ? "active" : ""}"
                  @click=${() => void this.handleSelectPermissionMode(mode)}
                >
                  ${mode}
                </button>
              `,
            )}
          </div>
        </div>
      </div>
    `;
  }

  override render() {
    const working = this.status === "working";
    const closed = this.status === "closed";
    const exited = this.status === "exited" || closed;
    const modelLabel = this.session?.model_name || this.session?.model_id || msg("Default model");

    return html`
      <div class="chat-root">
        <div class="messages" role="log" aria-live="polite">
          ${
            this.messages.length === 0
              ? html`<div class="empty">
                  ${msg("Ask Pi to build a chart, table, or interactive UI on the canvas.")}
                </div>`
              : this.messages.map((m) => this.renderMessage(m))
          }
          ${working ? html`<div class="working-indicator">${msg("Pi is working…")}</div>` : ""}
        </div>

        ${this.renderPermissions()}
        ${this.error ? html`<div class="err-bar" role="alert">${this.error}</div>` : ""}
        ${
          this.showForkMenu
            ? html`
                <div class="popover">
                  <div class="pop-label">${msg("Fork conversation from message")}</div>
                  ${
                    this.forkCandidates.length === 0
                      ? html`<div class="muted">${msg("No messages to fork")}</div>`
                      : this.forkCandidates.map(
                          (f) => html`
                            <button
                              class="fork-item"
                              @click=${() => void this.handleFork(f.entryId)}
                            >
                              ${f.text}
                            </button>
                          `,
                        )
                  }
                </div>
              `
            : ""
        }
        ${this.renderModelPanel()}
        ${
          this.mentionFiles.length > 0
            ? html`
                <div class="mentions">
                  ${this.mentionFiles.map(
                    (f) => html`<button @click=${() => this.insertMention(f)}>@${f}</button>`,
                  )}
                </div>
              `
            : ""
        }

        <div class="composer">
          ${
            this.attachments.length > 0
              ? html`
                  <div class="att-row">
                    ${this.attachments.map(
                      (a, i) => html`
                        <span class="att-chip">
                          ${a.name}
                          <button
                            aria-label=${msg(str`Remove ${a.name}`)}
                            @click=${() => {
                              this.attachments = this.attachments.filter((_, idx) => idx !== i);
                            }}
                          >
                            ×
                          </button>
                        </span>
                      `,
                    )}
                  </div>
                `
              : ""
          }
          <textarea
            aria-label=${msg("Message input")}
            placeholder=${
              closed
                ? msg("Session closed.")
                : exited
                  ? msg("Send a message to resume this session…")
                  : msg("Type a message… (/compact, /clear, /fork, @file)")
            }
            .value=${this.draft}
            ?disabled=${closed}
            rows="3"
            @input=${this.handleInput}
            @keydown=${this.handleKeyDown}
          ></textarea>
          <div class="toolbar">
            <div class="toolbar-left">
              <label class="file-btn" title=${msg("Attach file")}>
                +
                <input
                  type="file"
                  multiple
                  hidden
                  ?disabled=${closed}
                  @change=${(e: Event) => {
                    const input = e.target as HTMLInputElement;
                    void this.handleFiles(input.files);
                    input.value = "";
                  }}
                />
              </label>
              <button
                class="model-btn"
                ?disabled=${exited}
                @click=${() => {
                  this.showModelMenu = !this.showModelMenu;
                  if (this.showModelMenu && this.models.length === 0) {
                    void this.refreshCatalogs(this.sessionId);
                  }
                }}
              >
                ${modelLabel}
                ${this.session?.thinking_level ? html`· ${this.session.thinking_level}` : ""}
              </button>
              ${
                this.session?.usage
                  ? html`<metamong-usage-ring .usage=${this.session.usage}></metamong-usage-ring>`
                  : ""
              }
            </div>
            <div class="toolbar-right">
              ${
                working
                  ? html`
                      <button
                        class="btn-secondary"
                        ?disabled=${!this.draft.trim()}
                        @click=${() => void this.handleSend("steer")}
                      >
                        ${msg("Steer")}
                      </button>
                      <button
                        class="btn-danger"
                        @click=${() => void this.runAction(() => interruptSession(this.sessionId))}
                      >
                        ${msg("Stop")}
                      </button>
                    `
                  : html`
                      <button
                        class="btn-primary"
                        ?disabled=${closed || this.sending || (!this.draft.trim() && this.attachments.length === 0)}
                        @click=${() => void this.handleSend("send")}
                      >
                        ${msg("Send")}
                      </button>
                    `
              }
            </div>
          </div>
          ${
            this.commands.length > 0 && this.draft.startsWith("/")
              ? html`
                  <div class="cmd-hints">
                    ${this.commands
                      .filter((c) => `/${c.name}`.startsWith(this.draft.trim()))
                      .slice(0, 6)
                      .map(
                        (c) => html`
                          <button
                            @click=${() => {
                              this.draft = `/${c.name} `;
                            }}
                          >
                            /${c.name}
                          </button>
                        `,
                      )}
                  </div>
                `
              : ""
          }
        </div>
      </div>
    `;
  }

  static override styles = [
    controls,
    css`
      :host {
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        color: var(--text, #e8eaed);
      }
      .chat-root {
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        position: relative;
      }
      .messages {
        flex: 1;
        overflow-y: auto;
        padding: 16px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .empty {
        color: #8b949e;
        font-size: 13px;
        margin: auto;
        text-align: center;
        max-width: 280px;
      }
      .msg {
        display: flex;
        flex-direction: column;
        gap: 6px;
        font-size: 13.5px;
        line-height: 1.55;
      }
      .msg-user {
        align-self: flex-end;
        max-width: 88%;
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 10px;
        padding: 8px 12px;
      }
      .msg-assistant {
        align-self: stretch;
      }
      .msg-err .msg-text {
        color: #f87171;
      }
      .msg-text {
        white-space: pre-wrap;
        word-break: break-word;
      }
      .thinking {
        font-size: 12px;
        color: #9aa0a6;
        border-left: 2px solid rgba(255, 255, 255, 0.15);
        padding-left: 8px;
      }
      .thinking pre {
        white-space: pre-wrap;
        margin: 4px 0 0;
        font-family: inherit;
      }
      .tools {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .tool {
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 6px;
        padding: 4px 8px;
        font-size: 12px;
      }
      .tool-err {
        border-color: rgba(248, 113, 113, 0.4);
      }
      .tool summary {
        display: flex;
        align-items: center;
        gap: 6px;
        cursor: pointer;
      }
      .tool-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #34d399;
        flex-shrink: 0;
      }
      .tool-dot.running {
        background: #fbbf24;
      }
      .tool-name {
        font-weight: 600;
      }
      .tool-args {
        color: #9aa0a6;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex: 1;
      }
      .tool-dur {
        color: #8b949e;
        font-size: 11px;
      }
      .tool-out {
        margin: 6px 0 0;
        padding: 6px;
        background: rgba(0, 0, 0, 0.35);
        border-radius: 4px;
        font-size: 11.5px;
        max-height: 200px;
        overflow: auto;
        white-space: pre-wrap;
      }
      .stream-cursor {
        display: inline-block;
        width: 7px;
        height: 14px;
        background: #60a5fa;
        vertical-align: middle;
      }
      .working-indicator {
        font-size: 12px;
        color: #9aa0a6;
      }
      .compact-divider {
        text-align: center;
        font-size: 11px;
        color: #8b949e;
        border-top: 1px dashed rgba(255, 255, 255, 0.14);
        padding-top: 6px;
      }
      .permissions {
        padding: 8px 12px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        border-top: 1px solid rgba(255, 255, 255, 0.1);
      }
      .perm-card {
        background: rgba(251, 191, 36, 0.08);
        border: 1px solid rgba(251, 191, 36, 0.3);
        border-radius: 8px;
        padding: 10px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .perm-title {
        font-weight: 600;
        font-size: 13px;
      }
      .perm-detail {
        margin: 0;
        padding: 6px;
        background: rgba(0, 0, 0, 0.3);
        border-radius: 4px;
        font-size: 12px;
        white-space: pre-wrap;
      }
      .perm-reason {
        background: rgba(0, 0, 0, 0.25);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 4px;
        color: inherit;
        padding: 4px 8px;
        font-size: 12px;
      }
      .perm-actions {
        display: flex;
        gap: 6px;
      }
      .err-bar {
        padding: 6px 12px;
        font-size: 12px;
        color: #fca5a5;
        background: rgba(239, 68, 68, 0.12);
      }
      .popover {
        margin: 0 12px 6px;
        padding: 10px;
        border-radius: 8px;
        background: #181a20;
        border: 1px solid rgba(255, 255, 255, 0.14);
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .pop-label {
        font-size: 11px;
        color: #9aa0a6;
        margin-bottom: 4px;
      }
      .pop-section select {
        width: 100%;
        background: #0f1116;
        color: inherit;
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-radius: 6px;
        padding: 5px 8px;
        font-size: 12px;
      }
      .chip-row {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
      }
      .chip {
        font-size: 11px;
        padding: 3px 8px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.1);
        color: inherit;
        cursor: pointer;
      }
      .chip.active {
        background: #2563eb;
        border-color: #3b82f6;
      }
      .fork-item {
        text-align: left;
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 6px;
        padding: 6px 8px;
        color: inherit;
        cursor: pointer;
        font-size: 12px;
      }
      .mentions,
      .cmd-hints {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        padding: 4px 12px;
      }
      .composer {
        border-top: 1px solid rgba(255, 255, 255, 0.1);
        padding: 10px 12px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .att-row {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .att-chip {
        font-size: 11.5px;
        background: rgba(255, 255, 255, 0.08);
        border-radius: 6px;
        padding: 2px 6px;
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      textarea {
        width: 100%;
        box-sizing: border-box;
        resize: vertical;
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 8px;
        color: inherit;
        padding: 8px 10px;
        font-family: inherit;
        font-size: 13px;
      }
      .toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .toolbar-left,
      .toolbar-right {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .file-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.08);
        cursor: pointer;
        font-weight: 600;
      }
      .model-btn {
        font-size: 12px;
        padding: 4px 8px;
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.12);
        color: inherit;
        cursor: pointer;
      }
      .btn-primary {
        background: #2563eb;
        color: #fff;
        border: none;
        border-radius: 6px;
        padding: 5px 12px;
        font-size: 12px;
        cursor: pointer;
      }
      .btn-secondary {
        background: rgba(255, 255, 255, 0.1);
        color: inherit;
        border: none;
        border-radius: 6px;
        padding: 5px 10px;
        font-size: 12px;
        cursor: pointer;
      }
      .btn-danger {
        background: #dc2626;
        color: #fff;
        border: none;
        border-radius: 6px;
        padding: 5px 12px;
        font-size: 12px;
        cursor: pointer;
      }
      button:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
    `,
  ];
}

customElements.define("metamong-chat", MetamongChat);
