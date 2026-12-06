import { msg, str } from "@lit/localize";
import { LitElement, css, html, type PropertyValues } from "lit";
import { errorText } from "./errors";
import { arrowUpIcon, checkIcon, chevronIcon, plusIcon, shieldIcon, stopIcon } from "./icons";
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

const THINKING_LEVELS: Array<{
  id: string;
  label: string;
  short: string;
  desc: string;
  bars: number;
}> = [
  { id: "off", label: "Off", short: "Off", desc: "Direct response, no thinking", bars: 0 },
  { id: "minimal", label: "Minimal", short: "Min", desc: "Quick sanity check", bars: 1 },
  { id: "low", label: "Low", short: "Low", desc: "Light reasoning", bars: 1 },
  { id: "medium", label: "Medium", short: "Med", desc: "Balanced speed & depth", bars: 2 },
  { id: "high", label: "High", short: "High", desc: "Deep multi-step reasoning", bars: 3 },
  { id: "xhigh", label: "Extra High", short: "XHigh", desc: "Extended deep analysis", bars: 3 },
  { id: "max", label: "Max", short: "Max", desc: "Maximum reasoning budget", bars: 3 },
];

const PERMISSION_MODES: Array<{ id: string; label: string; desc: string }> = [
  { id: "auto", label: "Auto", desc: "Run tools automatically without prompting" },
  { id: "manual", label: "Manual", desc: "Ask for approval before running tools" },
  { id: "plan", label: "Plan", desc: "Plan first without mutating files or state" },
];

type ComposerMenu = "none" | "model" | "effort" | "permission";

const BUILTIN_COMMANDS: ComposerCommand[] = [
  { name: "compact", kind: "builtin", description: "Summarize conversation to save context" },
  { name: "clear", kind: "builtin", description: "Clear conversation history in this session" },
  { name: "fork", kind: "builtin", description: "Branch from an earlier message" },
];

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
    openMenu: { state: true },
    showForkMenu: { state: true },
    slashIndex: { state: true },
    slashDismissed: { state: true },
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
  declare private openMenu: ComposerMenu;
  declare private showForkMenu: boolean;
  declare private slashIndex: number;
  declare private slashDismissed: boolean;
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
    this.openMenu = "none";
    this.showForkMenu = false;
    this.slashIndex = 0;
    this.slashDismissed = false;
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
    window.addEventListener("pointerdown", this.handleOutsidePointerDown);
    window.addEventListener("keydown", this.handleWindowKeyDown);
    if (this.sessionId) {
      void this.loadSessionData();
    }
  }

  override disconnectedCallback(): void {
    window.removeEventListener("pointerdown", this.handleOutsidePointerDown);
    window.removeEventListener("keydown", this.handleWindowKeyDown);
    this.offChat?.();
    this.offPerms?.();
    super.disconnectedCallback();
  }

  private handleOutsidePointerDown = (e: PointerEvent): void => {
    if (this.openMenu === "none" && !this.showForkMenu) return;
    if (!e.composedPath().includes(this)) {
      this.openMenu = "none";
      this.showForkMenu = false;
    }
  };

  private handleWindowKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && (this.openMenu !== "none" || this.showForkMenu)) {
      this.openMenu = "none";
      this.showForkMenu = false;
    }
  };

  protected override updated(changed: PropertyValues): void {
    if (changed.has("sessionId") && this.sessionId) {
      this.messages = [];
      this.permissions = [];
      this.error = "";
      this.openMenu = "none";
      this.showForkMenu = false;
      void this.loadSessionData();
    }
    if (changed.has("draft")) {
      this.syncTextareaHeight();
    }
  }

  private syncTextareaHeight(): void {
    const ta = this.renderRoot.querySelector("textarea");
    if (!ta) return;
    ta.style.height = "auto";
    const maxHeight = Math.max(220, Math.floor((window.innerHeight || 800) * 0.42));
    const scrollH = ta.scrollHeight;
    if (scrollH > 0) {
      const next = Math.min(scrollH, maxHeight);
      ta.style.height = `${next}px`;
      ta.style.overflowY = scrollH > maxHeight ? "auto" : "hidden";
    } else {
      ta.style.overflowY = "hidden";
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
    this.slashIndex = 0;
    this.slashDismissed = false;
    this.syncTextareaHeight();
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

  private filteredSlashCommands(): ComposerCommand[] {
    if (this.slashDismissed) return [];
    const match = /^\/([^\s]*)$/.exec(this.draft);
    if (!match) return [];
    const query = match[1].toLowerCase();
    const seen = new Set<string>();
    const all: ComposerCommand[] = [];
    for (const c of [...BUILTIN_COMMANDS, ...this.commands]) {
      if (!c.name || seen.has(c.name)) continue;
      seen.add(c.name);
      all.push(c);
    }
    return all.filter(
      (c) =>
        c.name.toLowerCase().includes(query) || (c.description ?? "").toLowerCase().includes(query),
    );
  }

  private selectSlashCommand(cmd: ComposerCommand): void {
    this.draft = `/${cmd.name} `;
    this.slashDismissed = true;
    this.slashIndex = 0;
    const ta = this.renderRoot.querySelector("textarea");
    ta?.focus();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    const slashItems = this.filteredSlashCommands();
    if (slashItems.length > 0 && !e.isComposing) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        this.slashIndex = (this.slashIndex + 1) % slashItems.length;
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        this.slashIndex = (this.slashIndex - 1 + slashItems.length) % slashItems.length;
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        this.slashDismissed = true;
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        const chosen = slashItems[this.slashIndex] ?? slashItems[0];
        if (chosen) this.selectSlashCommand(chosen);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        const chosen = slashItems[this.slashIndex] ?? slashItems[0];
        const exact = this.draft.trim() === `/${chosen?.name}`;
        if (chosen && !exact) {
          e.preventDefault();
          this.selectSlashCommand(chosen);
          return;
        }
      }
    }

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

  private renderEffortBars(bars: number) {
    return html`<span class="effort-bars" aria-hidden="true">
      <span class="bar b1 ${bars >= 1 ? "on" : ""}"></span>
      <span class="bar b2 ${bars >= 2 ? "on" : ""}"></span>
      <span class="bar b3 ${bars >= 3 ? "on" : ""}"></span>
    </span>`;
  }

  private renderSlashMenu() {
    const items = this.filteredSlashCommands();
    if (items.length === 0) return "";
    const activeIdx = Math.min(this.slashIndex, items.length - 1);

    return html`
      <div class="slash-popover" role="listbox" aria-label=${msg("Slash commands")}>
        <div class="slash-head">
          <span class="slash-title">${msg("Commands")}</span>
          <span class="slash-kbd">↑↓ · Tab · ↵ · Esc</span>
        </div>
        <div class="slash-list">
          ${items.map(
            (c, i) => html`
              <button
                type="button"
                role="option"
                class="slash-item ${i === activeIdx ? "active" : ""}"
                data-slash-name=${c.name}
                aria-selected=${i === activeIdx ? "true" : "false"}
                @mouseenter=${() => {
                  this.slashIndex = i;
                }}
                @mousedown=${(e: MouseEvent) => {
                  e.preventDefault();
                  this.selectSlashCommand(c);
                }}
              >
                <span class="slash-main">
                  <span class="slash-name">/${c.name}</span>
                  ${c.description ? html`<span class="slash-desc">${c.description}</span>` : ""}
                </span>
                ${c.kind ? html`<span class="slash-kind slash-kind-${c.kind}">${c.kind}</span>` : ""}
              </button>
            `,
          )}
        </div>
      </div>
    `;
  }

  private renderComposerPopover() {
    if (this.openMenu === "none") return "";
    const curProvider = this.session?.provider ?? "";
    const curModel = this.session?.model_id ?? "";
    const curThinking = this.session?.thinking_level || "medium";
    const curPerm = this.session?.permission_mode || "auto";

    if (this.openMenu === "model") {
      const modelOptions = this.visibleModels();
      return html`
        <div class="popover model-popover" role="dialog" aria-label=${msg("Model settings")}>
          <div class="pop-section">
            <div class="pop-label">${msg("Model")}</div>
            <div class="model-option-list" role="listbox" aria-label=${msg("Model")}>
              ${
                modelOptions.length === 0
                  ? html`<div class="model-opt active" role="option" aria-selected="true">
                      <span class="model-opt-main">
                        <span class="model-opt-name">
                          ${this.session?.model_name || curModel || msg("Default")}
                        </span>
                        ${curProvider ? html`<span class="model-opt-prov">${curProvider}</span>` : ""}
                      </span>
                      <span class="model-opt-check">${checkIcon(13)}</span>
                    </div>`
                  : modelOptions.map((m) => {
                      const selected = m.provider === curProvider && m.id === curModel;
                      return html`
                        <button
                          type="button"
                          role="option"
                          class="model-opt ${selected ? "active" : ""}"
                          data-model-value="${m.provider}/${m.id}"
                          aria-selected=${selected ? "true" : "false"}
                          @click=${() => {
                            void this.handleSelectModel(m.provider, m.id);
                            this.openMenu = "none";
                          }}
                        >
                          <span class="model-opt-main">
                            <span class="model-opt-name">${m.name || m.id}</span>
                            <span class="model-opt-prov">${m.provider}</span>
                          </span>
                          ${selected ? html`<span class="model-opt-check">${checkIcon(13)}</span>` : ""}
                        </button>
                      `;
                    })
              }
            </div>
          </div>
        </div>
      `;
    }

    if (this.openMenu === "effort") {
      return html`
        <div class="popover effort-popover" role="dialog" aria-label=${msg("Thinking effort")}>
          <div class="pop-section">
            <div class="pop-label">${msg("Thinking effort")}</div>
            <div class="choice-list" role="listbox" aria-label=${msg("Thinking effort")}>
              ${THINKING_LEVELS.map((lvl) => {
                const selected = curThinking === lvl.id;
                return html`
                  <button
                    type="button"
                    role="option"
                    class="choice-opt ${selected ? "active" : ""}"
                    data-effort-value=${lvl.id}
                    aria-selected=${selected ? "true" : "false"}
                    @click=${() => {
                      void this.handleSelectThinking(lvl.id);
                      this.openMenu = "none";
                    }}
                  >
                    ${this.renderEffortBars(lvl.bars)}
                    <span class="choice-text">
                      <span class="choice-title">${lvl.label}</span>
                      <span class="choice-desc">${lvl.desc}</span>
                    </span>
                    ${selected ? html`<span class="model-opt-check">${checkIcon(13)}</span>` : ""}
                  </button>
                `;
              })}
            </div>
          </div>
        </div>
      `;
    }

    return html`
      <div class="popover perm-popover" role="dialog" aria-label=${msg("Permission mode")}>
        <div class="pop-section">
          <div class="pop-label">${msg("Permission mode")}</div>
          <div class="choice-list" role="listbox" aria-label=${msg("Permission mode")}>
            ${PERMISSION_MODES.map((mode) => {
              const selected = curPerm === mode.id;
              return html`
                <button
                  type="button"
                  role="option"
                  class="choice-opt ${selected ? "active" : ""}"
                  data-perm-value=${mode.id}
                  aria-selected=${selected ? "true" : "false"}
                  @click=${() => {
                    void this.handleSelectPermissionMode(mode.id);
                    this.openMenu = "none";
                  }}
                >
                  <span class="perm-dot perm-dot-${mode.id}" aria-hidden="true"></span>
                  <span class="choice-text">
                    <span class="choice-title">${mode.label}</span>
                    <span class="choice-desc">${mode.desc}</span>
                  </span>
                  ${selected ? html`<span class="model-opt-check">${checkIcon(13)}</span>` : ""}
                </button>
              `;
            })}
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
                  <img class="empty-logo" src="/logo.png" alt="" width="40" height="40" />
                  <p class="empty-title">
                    ${msg("Ask Pi to build a chart, table, or interactive UI on the canvas.")}
                  </p>
                  <div class="empty-hints">
                    <button
                      type="button"
                      class="hint-chip"
                      @click=${() => {
                        this.draft = "Draw a monthly revenue line chart on the canvas";
                      }}
                    >
                      ${msg("Build a revenue chart")}
                    </button>
                    <button
                      type="button"
                      class="hint-chip"
                      @click=${() => {
                        this.draft = "Create an interactive filterable table on the canvas";
                      }}
                    >
                      ${msg("Create an interactive table")}
                    </button>
                  </div>
                </div>`
              : this.messages.map((m) => this.renderMessage(m))
          }
          ${
            working
              ? html`<div class="working-indicator">
                  <span class="pulse-dot" aria-hidden="true"></span>
                  <span>${msg("Pi is working…")}</span>
                </div>`
              : ""
          }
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
        ${this.renderComposerPopover()}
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
          ${this.renderSlashMenu()}
          <div class="composer-box">
            ${
              this.attachments.length > 0
                ? html`
                    <div class="att-row">
                      ${this.attachments.map(
                        (a, i) => html`
                          <span class="att-chip">
                            ${a.name}
                            <button
                              type="button"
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
                    : msg("Ask anything… (/compact, /clear, /fork, @file)")
              }
              .value=${this.draft}
              ?disabled=${closed}
              rows="1"
              @input=${this.handleInput}
              @keydown=${this.handleKeyDown}
            ></textarea>
            <div class="toolbar">
              <div class="toolbar-left">
                <label class="file-btn" title=${msg("Attach file")}>
                  ${plusIcon(14)}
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
                  type="button"
                  class="pill-btn model-btn ${this.openMenu === "model" ? "active" : ""}"
                  ?disabled=${exited}
                  @click=${() => {
                    this.openMenu = this.openMenu === "model" ? "none" : "model";
                    if (this.openMenu === "model" && this.models.length === 0) {
                      void this.refreshCatalogs(this.sessionId);
                    }
                  }}
                >
                  <span class="model-name">${modelLabel}</span>
                  <span class="model-chev">${chevronIcon(11, this.openMenu !== "model")}</span>
                </button>
                <button
                  type="button"
                  class="pill-btn effort-btn ${this.openMenu === "effort" ? "active" : ""}"
                  title=${msg("Thinking effort")}
                  aria-label=${msg("Thinking effort")}
                  ?disabled=${exited}
                  @click=${() => {
                    this.openMenu = this.openMenu === "effort" ? "none" : "effort";
                  }}
                >
                  ${this.renderEffortBars(
                    THINKING_LEVELS.find((l) => l.id === (this.session?.thinking_level || "medium"))
                      ?.bars ?? 2,
                  )}
                  <span>
                    ${
                      THINKING_LEVELS.find(
                        (l) => l.id === (this.session?.thinking_level || "medium"),
                      )?.short ?? "Med"
                    }
                  </span>
                </button>
                <button
                  type="button"
                  class="pill-btn perm-btn perm-mode-${this.session?.permission_mode || "auto"} ${this.openMenu === "permission" ? "active" : ""}"
                  title=${msg("Permission mode")}
                  aria-label=${msg("Permission mode")}
                  ?disabled=${exited}
                  @click=${() => {
                    this.openMenu = this.openMenu === "permission" ? "none" : "permission";
                  }}
                >
                  ${shieldIcon(12)}
                  <span>
                    ${
                      PERMISSION_MODES.find(
                        (p) => p.id === (this.session?.permission_mode || "auto"),
                      )?.label ?? msg("Auto")
                    }
                  </span>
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
                          type="button"
                          class="btn-secondary"
                          ?disabled=${!this.draft.trim()}
                          @click=${() => void this.handleSend("steer")}
                        >
                          ${msg("Steer")}
                        </button>
                        <button
                          type="button"
                          class="btn-danger stop-btn"
                          aria-label=${msg("Stop")}
                          title=${msg("Stop")}
                          @click=${() => void this.runAction(() => interruptSession(this.sessionId))}
                        >
                          ${stopIcon(12)}
                        </button>
                      `
                    : html`
                        <button
                          type="button"
                          class="btn-primary send-btn"
                          aria-label=${msg("Send")}
                          title=${msg("Send")}
                          ?disabled=${closed || this.sending || (!this.draft.trim() && this.attachments.length === 0)}
                          @click=${() => void this.handleSend("send")}
                        >
                          ${arrowUpIcon(14)}
                        </button>
                      `
                }
              </div>
            </div>
          </div>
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
        padding: 18px 16px 20px;
        display: flex;
        flex-direction: column;
        gap: 16px;
      }
      .empty {
        margin: auto;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 12px;
        text-align: center;
        max-width: 280px;
        padding: 16px;
      }
      .empty-logo {
        width: 40px;
        height: 40px;
        border-radius: 10px;
        opacity: 0.9;
      }
      .empty-title {
        margin: 0;
        color: #9aa0a6;
        font-size: 13px;
        line-height: 1.5;
      }
      .empty-hints {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 6px;
        margin-top: 4px;
      }
      .hint-chip {
        font-size: 11.5px;
        padding: 5px 10px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.09);
        color: #c4c7ce;
      }
      .hint-chip:hover {
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
      }
      .msg {
        display: flex;
        flex-direction: column;
        gap: 8px;
        font-size: 13.5px;
        line-height: 1.6;
      }
      .msg-user {
        align-self: stretch;
        background: rgba(255, 255, 255, 0.045);
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-left: 2.5px solid #4c8dff;
        border-radius: 8px;
        padding: 10px 13px;
      }
      .msg-assistant {
        align-self: stretch;
        padding: 2px 2px 4px;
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
        background: rgba(255, 255, 255, 0.025);
        border: 1px solid rgba(255, 255, 255, 0.06);
        border-left: 2px solid rgba(167, 139, 250, 0.55);
        border-radius: 6px;
        padding: 6px 10px;
      }
      .thinking summary {
        cursor: pointer;
        font-weight: 500;
        color: #b4b7c0;
      }
      .thinking pre {
        white-space: pre-wrap;
        margin: 6px 0 0;
        font-family: inherit;
        line-height: 1.5;
      }
      .tools {
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      .tool {
        background: rgba(255, 255, 255, 0.03);
        border: 1px solid rgba(255, 255, 255, 0.07);
        border-radius: 7px;
        padding: 6px 10px;
        font-size: 12px;
      }
      .tool:hover {
        border-color: rgba(255, 255, 255, 0.12);
      }
      .tool-err {
        border-color: rgba(248, 113, 113, 0.4);
      }
      .tool summary {
        display: flex;
        align-items: center;
        gap: 7px;
        cursor: pointer;
        list-style: none;
      }
      .tool summary::-webkit-details-marker {
        display: none;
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
        animation: mm-pulse 1.2s ease-in-out infinite;
      }
      .tool-name {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11.5px;
        font-weight: 600;
        color: #d8dce4;
      }
      .tool-args {
        color: #8b8d96;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex: 1;
        font-size: 11.5px;
      }
      .tool-dur {
        color: #6b7280;
        font-size: 11px;
        font-variant-numeric: tabular-nums;
      }
      .tool-out {
        margin: 8px 0 0;
        padding: 8px 10px;
        background: rgba(0, 0, 0, 0.35);
        border-radius: 6px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11.5px;
        max-height: 200px;
        overflow: auto;
        white-space: pre-wrap;
      }
      .stream-cursor {
        display: inline-block;
        width: 6px;
        height: 14px;
        border-radius: 2px;
        background: #60a5fa;
        vertical-align: middle;
        animation: mm-pulse 0.9s ease-in-out infinite;
      }
      .working-indicator {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-size: 12px;
        color: #9aa0a6;
        padding: 2px 4px;
      }
      .pulse-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #60a5fa;
        animation: mm-pulse 1.2s ease-in-out infinite;
      }
      @keyframes mm-pulse {
        0%,
        100% {
          opacity: 1;
        }
        50% {
          opacity: 0.35;
        }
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
        margin: 0 14px 8px;
        padding: 14px;
        border-radius: 12px;
        background: #181a22;
        border: 1px solid rgba(255, 255, 255, 0.12);
        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.5);
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .pop-section {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .pop-label {
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.03em;
        text-transform: uppercase;
        color: #8b8d96;
      }
      .model-option-list {
        max-height: 210px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .model-opt {
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid transparent;
        background: rgba(255, 255, 255, 0.025);
        color: #d8dce4;
        text-align: left;
        cursor: pointer;
      }
      .model-opt:hover {
        background: rgba(255, 255, 255, 0.07);
      }
      .model-opt.active {
        background: rgba(37, 99, 235, 0.2);
        border-color: rgba(59, 130, 246, 0.45);
        color: #fff;
      }
      .model-opt-main {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1;
      }
      .model-opt-name {
        font-size: 12.5px;
        font-weight: 500;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .model-opt-prov {
        font-size: 10.5px;
        padding: 1px 6px;
        border-radius: 4px;
        background: rgba(255, 255, 255, 0.08);
        color: #9aa0a6;
        flex-shrink: 0;
      }
      .model-opt-check {
        display: inline-flex;
        color: #60a5fa;
        flex-shrink: 0;
      }
      .chip-row {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .chip {
        font-size: 11.5px;
        padding: 5px 10px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.1);
        color: #c4c7ce;
        cursor: pointer;
      }
      .chip:hover {
        background: rgba(255, 255, 255, 0.1);
        color: #fff;
      }
      .chip.active {
        background: rgba(37, 99, 235, 0.3);
        border-color: rgba(59, 130, 246, 0.6);
        color: #fff;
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
      .mentions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        padding: 0 14px 6px;
      }
      .slash-popover {
        border-radius: 12px;
        background: #181a22;
        border: 1px solid rgba(255, 255, 255, 0.12);
        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.5);
        overflow: hidden;
        margin-bottom: 4px;
      }
      .slash-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 8px 12px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.07);
        font-size: 11px;
      }
      .slash-title {
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: #8b8d96;
      }
      .slash-kbd {
        color: #6b7280;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 10.5px;
      }
      .slash-list {
        max-height: 240px;
        overflow-y: auto;
        padding: 6px;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .slash-item {
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid transparent;
        background: transparent;
        color: #d8dce4;
        text-align: left;
        cursor: pointer;
      }
      .slash-item:hover,
      .slash-item.active {
        background: rgba(37, 99, 235, 0.2);
        border-color: rgba(59, 130, 246, 0.4);
        color: #fff;
      }
      .slash-main {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
        flex: 1;
      }
      .slash-name {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12.5px;
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .slash-desc {
        font-size: 11.5px;
        color: #8b8d96;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .slash-item.active .slash-desc {
        color: #b4c6e7;
      }
      .slash-kind {
        font-size: 10.5px;
        padding: 2px 7px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.07);
        color: #9aa0a6;
        flex-shrink: 0;
      }
      .slash-kind-skill {
        background: rgba(167, 139, 250, 0.16);
        color: #c4b5fd;
      }
      .slash-kind-builtin {
        background: rgba(52, 211, 153, 0.14);
        color: #6ee7b7;
      }
      .composer {
        padding: 10px 14px 14px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .composer-box {
        display: flex;
        flex-direction: column;
        background: #16181f;
        border: 1px solid rgba(255, 255, 255, 0.11);
        border-radius: 14px;
        box-shadow: 0 6px 22px rgba(0, 0, 0, 0.28);
        transition:
          border-color 140ms ease,
          box-shadow 140ms ease;
      }
      .composer-box:focus-within {
        border-color: rgba(76, 141, 255, 0.55);
        box-shadow:
          0 6px 24px rgba(0, 0, 0, 0.35),
          0 0 0 2px rgba(76, 141, 255, 0.14);
      }
      .att-row {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        padding: 10px 12px 0;
      }
      .att-chip {
        font-size: 11.5px;
        background: rgba(255, 255, 255, 0.07);
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 6px;
        padding: 2px 7px;
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      textarea {
        width: 100%;
        box-sizing: border-box;
        resize: none;
        overflow-y: hidden;
        background: transparent;
        border: none;
        outline: none;
        color: inherit;
        padding: 12px 14px 6px;
        font-family: inherit;
        font-size: 13.5px;
        line-height: 1.5;
        min-height: 44px;
      }
      textarea::placeholder {
        color: #6b7280;
      }
      .toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 10px 9px;
      }
      .toolbar-left,
      .toolbar-right {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .file-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 28px;
        height: 28px;
        border-radius: 8px;
        color: #9aa0a6;
        cursor: pointer;
        flex-shrink: 0;
      }
      .file-btn:hover {
        background: rgba(255, 255, 255, 0.08);
        color: #e8eaed;
      }
      .choice-list {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .choice-opt {
        width: 100%;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid transparent;
        background: rgba(255, 255, 255, 0.025);
        color: #d8dce4;
        text-align: left;
        cursor: pointer;
      }
      .choice-opt:hover {
        background: rgba(255, 255, 255, 0.07);
      }
      .choice-opt.active {
        background: rgba(37, 99, 235, 0.2);
        border-color: rgba(59, 130, 246, 0.45);
        color: #fff;
      }
      .choice-text {
        display: flex;
        flex-direction: column;
        gap: 2px;
        flex: 1;
        min-width: 0;
      }
      .choice-title {
        font-size: 12.5px;
        font-weight: 600;
      }
      .choice-desc {
        font-size: 11px;
        color: #8b8d96;
      }
      .effort-bars {
        display: inline-flex;
        align-items: flex-end;
        gap: 2px;
        height: 11px;
        flex-shrink: 0;
      }
      .effort-bars .bar {
        width: 2.5px;
        border-radius: 1px;
        background: rgba(255, 255, 255, 0.2);
      }
      .effort-bars .b1 {
        height: 4px;
      }
      .effort-bars .b2 {
        height: 7px;
      }
      .effort-bars .b3 {
        height: 11px;
      }
      .effort-bars .bar.on {
        background: #60a5fa;
      }
      .perm-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex-shrink: 0;
      }
      .perm-dot-auto {
        background: #34d399;
      }
      .perm-dot-manual {
        background: #fbbf24;
      }
      .perm-dot-plan {
        background: #a78bfa;
      }
      .pill-btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 26px;
        box-sizing: border-box;
        font-size: 11.5px;
        padding: 0 8px;
        border-radius: 7px;
        background: transparent;
        border: 1px solid transparent;
        color: #b4b7c0;
        cursor: pointer;
        flex-shrink: 0;
      }
      .pill-btn:hover:not(:disabled),
      .pill-btn.active {
        background: rgba(255, 255, 255, 0.08);
        border-color: rgba(255, 255, 255, 0.1);
        color: #e8eaed;
      }
      .model-btn {
        max-width: 155px;
      }
      .model-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .model-chev {
        display: inline-flex;
        opacity: 0.7;
        flex-shrink: 0;
      }
      .perm-mode-auto {
        color: #6ee7b7;
      }
      .perm-mode-manual {
        color: #fcd34d;
      }
      .perm-mode-plan {
        color: #c4b5fd;
      }
      .btn-primary {
        background: #2563eb;
        color: #fff;
        border: none;
        border-radius: 8px;
        padding: 5px 12px;
        font-size: 12px;
        cursor: pointer;
      }
      .send-btn,
      .stop-btn {
        width: 30px;
        height: 30px;
        padding: 0;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .send-btn:hover:not(:disabled) {
        background: #3b82f6;
      }
      .btn-secondary {
        background: rgba(255, 255, 255, 0.08);
        color: inherit;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 8px;
        padding: 5px 10px;
        font-size: 12px;
        cursor: pointer;
      }
      .btn-danger {
        background: #dc2626;
        color: #fff;
        border: none;
        border-radius: 8px;
        padding: 5px 12px;
        font-size: 12px;
        cursor: pointer;
      }
      button:disabled {
        opacity: 0.4;
        cursor: not-allowed;
      }
    `,
  ];
}

customElements.define("metamong-chat", MetamongChat);
