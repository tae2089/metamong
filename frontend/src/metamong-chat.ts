import { msg, str } from "@lit/localize";
import { LitElement, css, html, type PropertyValues } from "lit";
import { onFirstLine, onLastLine } from "./caret-line";
import { renderMarkdown } from "./chat-markdown";
import { errorText } from "./errors";
import {
  arrowUpIcon,
  checkIcon,
  chevronIcon,
  copyIcon,
  forkIcon,
  globeIcon,
  pencilIcon,
  plusIcon,
  rewindIcon,
  screenIcon,
  searchIcon,
  shieldIcon,
  sparkleIcon,
  stopIcon,
  terminalIcon,
  wrenchIcon,
} from "./icons";
import "./metamong-find-bar";
import type { MetamongFindBar } from "./metamong-find-bar";
import "./metamong-usage-ring";
import { TooltipController, tooltipStyles } from "./tooltip";
import { controls } from "./styles";
import { findTextRanges } from "./text-find";
import {
  changeModel,
  changePermissionMode,
  clearSession,
  compactSession,
  confirmConversationClear,
  copyCanvasRequest,
  forkSession,
  interruptSession,
  listAvailableModels,
  listCommandCatalog,
  listForkMessages,
  listMessages,
  listPermissions,
  onChatMessages,
  onPermissionsChanged,
  openURL,
  resolvePermission,
  runBash,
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
    copiedKey: { state: true },
    mentionFiles: { state: true },
    denyReasons: { state: true },
    showScrollBottom: { state: true },
    liveElapsedSec: { state: true },
    draggingFiles: { state: true },
    findOpen: { state: true },
    findQuery: { state: true },
    findCount: { state: true },
    findIndex: { state: true },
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
  declare private attachments: { name: string; path: string; previewUrl?: string }[];
  declare private sending: boolean;
  declare private error: string;
  declare private openMenu: ComposerMenu;
  declare private showForkMenu: boolean;
  declare private slashIndex: number;
  declare private slashDismissed: boolean;
  declare private copiedKey: string;
  declare private mentionFiles: string[];
  declare private denyReasons: Record<string, string>;
  declare private showScrollBottom: boolean;
  declare private liveElapsedSec: number;
  declare private draggingFiles: boolean;
  declare private findOpen: boolean;
  declare private findQuery: string;
  declare private findCount: number;
  declare private findIndex: number;

  private offChat?: () => void;
  private offPerms?: () => void;
  private copyTimer?: ReturnType<typeof setTimeout>;
  private stickToBottom = true;
  private workingStartMs = 0;
  private elapsedTimer?: ReturnType<typeof setInterval>;
  private findRanges: Range[] = [];
  private promptHistory: string[] = [];
  private historyIndex = -1;
  private historySavedDraft = "";
  private readonly tooltip = new TooltipController(this);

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
    this.copiedKey = "";
    this.mentionFiles = [];
    this.denyReasons = {};
    this.showScrollBottom = false;
    this.liveElapsedSec = 0;
    this.draggingFiles = false;
    this.findOpen = false;
    this.findQuery = "";
    this.findCount = 0;
    this.findIndex = -1;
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
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.stopElapsedTimer();
    this.revokeAllPreviews(this.attachments);
    this.clearFindHighlights();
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
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f") {
      if (this.closest("[hidden]")) return;
      e.preventDefault();
      this.findOpen = true;
      void this.updateComplete.then(() => {
        (
          this.renderRoot.querySelector("metamong-find-bar") as MetamongFindBar | null
        )?.focusInput();
      });
      return;
    }
    if (e.key === "Escape" && (this.openMenu !== "none" || this.showForkMenu)) {
      this.openMenu = "none";
      this.showForkMenu = false;
    }
  };

  protected override updated(changed: PropertyValues): void {
    if (changed.has("sessionId") && this.sessionId) {
      this.messages = [];
      this.permissions = [];
      this.commands = [];
      this.models = [];
      this.error = "";
      this.openMenu = "none";
      this.showForkMenu = false;
      this.stickToBottom = true;
      this.showScrollBottom = false;
      this.promptHistory = [];
      this.resetHistoryNav();
      void this.loadSessionData();
    } else if (
      changed.has("status") &&
      this.sessionId &&
      this.status !== "exited" &&
      this.status !== "closed" &&
      (this.commands.length === 0 || this.models.length === 0)
    ) {
      void this.refreshCatalogs(this.sessionId);
    }
    if (changed.has("status")) {
      this.syncElapsedTimer();
    }
    if (changed.has("messages") && this.findOpen && this.findQuery) {
      this.runFind(false);
    }
    if (changed.has("draft")) {
      this.syncTextareaHeight();
    }
  }

  private syncElapsedTimer(): void {
    if (this.status === "working") {
      if (!this.elapsedTimer) {
        this.workingStartMs = Date.now();
        this.liveElapsedSec = 0;
        this.elapsedTimer = setInterval(() => {
          this.liveElapsedSec = Math.floor((Date.now() - this.workingStartMs) / 1000);
        }, 1000);
      }
    } else {
      this.stopElapsedTimer();
    }
  }

  private stopElapsedTimer(): void {
    if (this.elapsedTimer) {
      clearInterval(this.elapsedTimer);
      this.elapsedTimer = undefined;
    }
    this.workingStartMs = 0;
    this.liveElapsedSec = 0;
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
      this.promptHistory = [];
      for (const m of msgs) {
        if (m.role === "user") {
          this.pushPromptHistory(m.text);
        }
      }
      this.resetHistoryNav();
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

  private handleMessagesScroll(e: Event): void {
    const el = e.currentTarget as HTMLElement;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    this.stickToBottom = dist <= 48;
    this.showScrollBottom = !this.stickToBottom;
  }

  private scrollToBottom(force = false): void {
    if (!force && !this.stickToBottom) return;
    if (force) {
      this.stickToBottom = true;
      this.showScrollBottom = false;
    }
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
      this.resetHistoryNav();
      if (await confirmConversationClear()) {
        await this.runAction(() => clearSession(this.sessionId));
      }
      return;
    }
    if (raw === "/compact" || raw.startsWith("/compact ")) {
      const instr = raw.slice("/compact".length).trim();
      this.draft = "";
      this.resetHistoryNav();
      await this.runAction(() => compactSession(this.sessionId, instr));
      return;
    }
    if (raw === "/fork") {
      this.draft = "";
      this.resetHistoryNav();
      await this.openForkMenu();
      return;
    }
    if (raw.startsWith("!")) {
      const cmd = raw.slice(1).trim();
      if (!cmd) return;
      const prevDraft = this.draft;
      this.draft = "";
      this.sending = true;
      try {
        await runBash(this.sessionId, cmd);
        this.pushPromptHistory(raw);
        this.resetHistoryNav();
      } catch (err) {
        this.draft = prevDraft;
        this.error = errorText(err);
      } finally {
        this.sending = false;
      }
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
    this.scrollToBottom(true);
    try {
      if (mode === "steer" && this.status === "working") {
        await steerSession(this.sessionId, text);
      } else {
        await sendMessage(this.sessionId, text);
      }
      if (raw) {
        this.pushPromptHistory(raw);
      }
      this.resetHistoryNav();
      this.revokeAllPreviews(prevAttachments);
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
    this.resetHistoryNav();
    this.slashIndex = 0;
    this.slashDismissed = false;
    this.syncTextareaHeight();
    if (
      this.draft.startsWith("/") &&
      this.commands.length === 0 &&
      this.sessionId &&
      this.status !== "exited" &&
      this.status !== "closed"
    ) {
      void this.refreshCatalogs(this.sessionId);
    }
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

  private revokeAllPreviews(list: { previewUrl?: string }[]): void {
    if (typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
    for (const item of list) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    }
  }

  private async handleFiles(files: FileList | File[] | null): Promise<void> {
    if (!files || files.length === 0) return;
    for (const file of Array.from(files)) {
      try {
        const savedPath = await saveAttachment(this.sessionId, file);
        const previewUrl =
          file.type.startsWith("image/") &&
          typeof URL !== "undefined" &&
          typeof URL.createObjectURL === "function"
            ? URL.createObjectURL(file)
            : undefined;
        this.attachments = [
          ...this.attachments,
          { name: file.name || "pasted-image.png", path: savedPath, previewUrl },
        ];
      } catch (err) {
        this.error = errorText(err);
      }
    }
  }

  private handlePaste(e: ClipboardEvent): void {
    const dt = e.clipboardData;
    if (!dt) return;
    const files: File[] = [];
    if (dt.files && dt.files.length > 0) {
      files.push(...Array.from(dt.files));
    } else if (dt.items) {
      for (const item of Array.from(dt.items)) {
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void this.handleFiles(files);
    }
  }

  private runFind(scroll = true): void {
    const roots = Array.from(this.renderRoot.querySelectorAll(".msg"));
    this.findRanges = findTextRanges(roots, this.findQuery);
    this.findCount = this.findRanges.length;
    if (this.findCount === 0) {
      this.findIndex = -1;
      this.clearFindHighlights();
      return;
    }
    this.findIndex = this.findIndex >= 0 && this.findIndex < this.findCount ? this.findIndex : 0;
    this.applyFindHighlights();
    if (scroll) this.scrollToFindMatch();
  }

  private stepFind(delta: number): void {
    if (this.findCount === 0) return;
    const base = this.findIndex < 0 ? 0 : this.findIndex;
    this.findIndex = (base + delta + this.findCount) % this.findCount;
    this.applyFindHighlights();
    this.scrollToFindMatch();
  }

  private closeFind(): void {
    this.findOpen = false;
    this.findQuery = "";
    this.findCount = 0;
    this.findIndex = -1;
    this.findRanges = [];
    this.clearFindHighlights();
  }

  private scrollToFindMatch(): void {
    const range = this.findRanges[this.findIndex];
    if (!range) return;
    const container = range.startContainer;
    const targetEl = container instanceof Element ? container : container.parentElement;
    targetEl?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }

  private applyFindHighlights(): void {
    const cssObj = globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined;
    const HighlightCtor = (
      globalThis as unknown as {
        Highlight?: new (...ranges: Range[]) => unknown;
      }
    ).Highlight;
    if (!cssObj?.highlights || !HighlightCtor) return;
    cssObj.highlights.set("mm-find", new HighlightCtor(...this.findRanges));
    const current = this.findRanges[this.findIndex];
    if (current) {
      cssObj.highlights.set("mm-find-current", new HighlightCtor(current));
    } else {
      cssObj.highlights.delete("mm-find-current");
    }
  }

  private clearFindHighlights(): void {
    const cssObj = globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined;
    cssObj?.highlights?.delete("mm-find");
    cssObj?.highlights?.delete("mm-find-current");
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

  private resetHistoryNav(): void {
    this.historyIndex = -1;
    this.historySavedDraft = "";
  }

  private pushPromptHistory(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (this.promptHistory[this.promptHistory.length - 1] !== trimmed) {
      this.promptHistory.push(trimmed);
    }
  }

  private applyHistoryDraft(text: string, ta: HTMLTextAreaElement): void {
    this.draft = text;
    ta.value = text;
    this.slashDismissed = true;
    this.syncTextareaHeight();
    const end = text.length;
    ta.setSelectionRange(end, end);
    void this.updateComplete.then(() => {
      ta.setSelectionRange(end, end);
    });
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

    if (
      (e.key === "ArrowUp" || e.key === "ArrowDown") &&
      !e.isComposing &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.shiftKey
    ) {
      const ta =
        e.target instanceof HTMLTextAreaElement
          ? e.target
          : this.renderRoot.querySelector("textarea");
      if (ta && ta.selectionStart === ta.selectionEnd) {
        if (
          e.key === "ArrowUp" &&
          this.promptHistory.length > 0 &&
          !ta.value.slice(0, ta.selectionStart).includes("\n") &&
          onFirstLine(ta, ta.selectionStart)
        ) {
          e.preventDefault();
          if (this.historyIndex === -1) {
            this.historySavedDraft = this.draft;
            this.historyIndex = this.promptHistory.length - 1;
          } else if (this.historyIndex > 0) {
            this.historyIndex -= 1;
          }
          this.applyHistoryDraft(this.promptHistory[this.historyIndex], ta);
          return;
        }
        if (
          e.key === "ArrowDown" &&
          this.historyIndex !== -1 &&
          !ta.value.slice(ta.selectionEnd).includes("\n") &&
          onLastLine(ta, ta.selectionEnd)
        ) {
          e.preventDefault();
          if (this.historyIndex < this.promptHistory.length - 1) {
            this.historyIndex += 1;
            this.applyHistoryDraft(this.promptHistory[this.historyIndex], ta);
          } else {
            const restored = this.historySavedDraft;
            this.resetHistoryNav();
            this.applyHistoryDraft(restored, ta);
          }
          return;
        }
      }
    }

    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void this.handleSend("send");
    }
  }

  private async copyText(key: string, text: string): Promise<void> {
    try {
      await copyCanvasRequest(text);
    } catch {
      try {
        await navigator.clipboard?.writeText(text);
      } catch {
        return;
      }
    }
    this.copiedKey = key;
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => {
      if (this.copiedKey === key) this.copiedKey = "";
    }, 1800);
  }

  private toolIcon(name: string) {
    const n = name.toLowerCase();
    if (n.includes("render_ui") || n.includes("request_input") || n.includes("canvas")) {
      return screenIcon(13);
    }
    if (n.includes("bash") || n.includes("shell") || n.includes("exec")) {
      return terminalIcon(13);
    }
    if (n.includes("edit") || n.includes("write")) {
      return pencilIcon(13);
    }
    if (n.includes("search") || n.includes("grep") || n.includes("find") || n.includes("glob")) {
      return searchIcon(13);
    }
    if (n.includes("web") || n.includes("fetch") || n.includes("http")) {
      return globeIcon(13);
    }
    return wrenchIcon(13);
  }

  private renderTool(t: ToolCallItem) {
    return html`
      <details class="tool ${t.is_error ? "tool-err" : ""}">
        <summary>
          <span class="tool-icon ${t.running ? "running" : ""}">${this.toolIcon(t.name)}</span>
          <span class="tool-label">
            <span class="tool-name">${t.name}</span>
            ${t.args ? html`<span class="tool-args">${t.args}</span>` : ""}
          </span>
          ${t.duration_ms ? html`<span class="tool-dur">${t.duration_ms}ms</span>` : ""}
          ${t.running ? html`<span class="tool-dot running"></span>` : ""}
          ${t.output ? html`<span class="tool-chev" aria-hidden="true">›</span>` : ""}
        </summary>
        ${t.output ? html`<pre class="tool-out">${t.output}</pre>` : ""}
      </details>
    `;
  }

  private formatDuration(ms: number): string {
    if (ms >= 60000) {
      const mins = Math.floor(ms / 60000);
      const secs = Math.round((ms % 60000) / 1000);
      return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
    }
    if (ms >= 1000) {
      const secs = ms >= 10000 ? Math.round(ms / 1000) : Number((ms / 1000).toFixed(1));
      return `${secs}s`;
    }
    return `${ms}ms`;
  }

  private formatWorkLabel(m: ChatMessage): string {
    const tools = m.tools ?? [];
    const running = m.streaming || tools.some((t) => t.running);
    if (running) {
      return this.liveElapsedSec > 0
        ? `${msg("Working…")} ${this.formatDuration(this.liveElapsedSec * 1000)}`
        : msg("Working…");
    }
    const toolMs = tools.reduce((acc, t) => acc + (t.duration_ms ?? 0), 0);
    const totalMs = m.duration_ms && m.duration_ms > 0 ? m.duration_ms : toolMs;
    if (totalMs > 0) {
      return `${this.formatDuration(totalMs)} ${msg("work completed")}`;
    }
    if (tools.length > 0) {
      return `${tools.length} ${msg("steps completed")}`;
    }
    return msg("Thinking completed");
  }

  private formatTimestamp(ts?: string): string {
    if (!ts) return "";
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  private renderWorkSummary(m: ChatMessage) {
    const tools = m.tools ?? [];
    const hasTools = tools.length > 0;
    const hasThinking = Boolean(m.thinking);
    const hasDuration = Boolean(m.duration_ms && m.duration_ms > 0);
    if (!hasTools && !hasThinking) {
      if (!hasDuration) return "";
      return html`<div class="work-summary-static">${this.formatWorkLabel(m)}</div>`;
    }
    const allDone = !m.streaming && tools.every((t) => !t.running);

    return html`
      <details class="work-summary">
        <summary class="work-toggle">
          <span>${this.formatWorkLabel(m)}</span>
          <span class="work-chev" aria-hidden="true">›</span>
        </summary>
        <div class="work-details">
          ${
            hasTools
              ? html`
                  <div class="work-group-head">
                    <span class="tool-icon">${terminalIcon(13)}</span>
                    <span>${tools.length} ${msg("commands ran")}</span>
                    ${allDone ? html`<span class="work-check">${checkIcon(12)}</span>` : ""}
                  </div>
                  <div class="tools">${tools.map((t) => this.renderTool(t))}</div>
                `
              : ""
          }
          ${
            hasThinking
              ? html`
                  <details class="thinking">
                    <summary>
                      <span class="think-icon">${sparkleIcon(12)}</span>
                      <span>${msg("Thinking")}</span>
                      <span class="tool-chev" aria-hidden="true">›</span>
                    </summary>
                    <pre>${m.thinking}</pre>
                  </details>
                `
              : ""
          }
        </div>
      </details>
    `;
  }

  private renderMessage(m: ChatMessage) {
    if (m.compacted) {
      return html`<div class="compact-divider">${msg("Conversation compacted")}</div>`;
    }
    const copyKey = `msg-${m.id}`;
    const isCopied = this.copiedKey === copyKey;
    const isAssistant = m.role === "assistant";
    const timeLabel = this.formatTimestamp(m.timestamp);

    return html`
      <article class="msg msg-${m.role} ${m.is_error ? "msg-err" : ""}">
        ${isAssistant ? this.renderWorkSummary(m) : ""}
        ${
          m.text
            ? isAssistant
              ? html`<div class="msg-md">
                  ${renderMarkdown(m.text, m.id, {
                    copiedKey: this.copiedKey,
                    onCopyCode: (k, code) => void this.copyText(k, code),
                    onOpenURL: (url) => void openURL(url),
                  })}
                </div>`
              : html`<div class="user-bubble">${m.text}</div>`
            : ""
        }
        ${m.streaming ? html`<span class="stream-cursor" aria-label=${msg("Streaming")}></span>` : ""}
        ${
          !isAssistant && m.text
            ? html`<div class="msg-footer msg-footer-user ${isCopied ? "copied" : ""}">
                <button
                  type="button"
                  class="msg-icon-btn"
                  aria-label=${msg("Copy message")}
                  data-tooltip=${isCopied ? msg("Copied") : msg("Copy message")}
                  @click=${() => void this.copyText(copyKey, m.text)}
                >
                  ${isCopied ? checkIcon(13) : copyIcon(13)}
                </button>
                ${timeLabel ? html`<span class="msg-time">${timeLabel}</span>` : ""}
                <button
                  type="button"
                  class="msg-icon-btn"
                  aria-label=${msg("Rewind to this message")}
                  data-tooltip=${msg("Rewind to this message. Restores the conversation to this point.")}
                  @click=${() => void this.openForkMenu()}
                >
                  ${rewindIcon(13)}
                </button>
              </div>`
            : ""
        }
        ${
          isAssistant && m.text && !m.streaming
            ? html`<div class="msg-footer msg-footer-assistant ${isCopied ? "copied" : ""}">
                <button
                  type="button"
                  class="msg-icon-btn"
                  aria-label=${msg("Copy message")}
                  data-tooltip=${isCopied ? msg("Copied") : msg("Copy response")}
                  @click=${() => void this.copyText(copyKey, m.text)}
                >
                  ${isCopied ? checkIcon(13) : copyIcon(13)}
                </button>
                <button
                  type="button"
                  class="msg-icon-btn"
                  aria-label=${msg("Fork conversation")}
                  data-tooltip=${msg("Fork from this response. The new chat includes the full response through the end of this turn.")}
                  @click=${() => void this.openForkMenu()}
                >
                  ${forkIcon(13)}
                </button>
                <button
                  type="button"
                  class="msg-icon-btn"
                  aria-label=${msg("Scroll to top")}
                  data-tooltip=${msg("Scroll to the top of this conversation.")}
                  @click=${() => {
                    const scroller = this.renderRoot.querySelector(".messages");
                    scroller?.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                >
                  ${arrowUpIcon(13)}
                </button>
                ${timeLabel ? html`<span class="msg-time">${timeLabel}</span>` : ""}
              </div>`
            : ""
        }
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
        ${
          this.findOpen
            ? html`
                <metamong-find-bar
                  class="find-bar"
                  .label=${msg("Find in chat")}
                  .inputLabel=${msg("Search messages")}
                  .query=${this.findQuery}
                  .count=${this.findCount}
                  .index=${this.findIndex}
                  @find-query=${(e: CustomEvent<string>) => {
                    this.findQuery = e.detail;
                    this.findIndex = 0;
                    this.runFind();
                  }}
                  @find-step=${(e: CustomEvent<number>) => this.stepFind(e.detail)}
                  @find-close=${() => this.closeFind()}
                ></metamong-find-bar>
              `
            : ""
        }
        <div class="messages" role="log" aria-live="polite" @scroll=${this.handleMessagesScroll}>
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
                  <span>
                    ${
                      this.liveElapsedSec > 0
                        ? `${msg("Pi is working…")} ${this.formatDuration(this.liveElapsedSec * 1000)}`
                        : msg("Pi is working…")
                    }
                  </span>
                </div>`
              : ""
          }
        </div>
        ${
          this.showScrollBottom
            ? html`<button
                type="button"
                class="scroll-bottom-btn"
                aria-label=${msg("Scroll to bottom")}
                data-tooltip=${msg("Scroll to the latest message.")}
                @click=${() => this.scrollToBottom(true)}
              >
                ${chevronIcon(15, true)}
              </button>`
            : ""
        }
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
          <div
            class="composer-box ${this.draft.trimStart().startsWith("!") ? "shell-mode" : ""} ${this.draggingFiles ? "dragging" : ""}"
            @dragover=${(e: DragEvent) => {
              if (e.dataTransfer?.types.includes("Files")) {
                e.preventDefault();
                this.draggingFiles = true;
              }
            }}
            @dragleave=${() => {
              this.draggingFiles = false;
            }}
            @drop=${(e: DragEvent) => {
              e.preventDefault();
              this.draggingFiles = false;
              if (e.dataTransfer?.files?.length) {
                void this.handleFiles(e.dataTransfer.files);
              }
            }}
          >
            ${
              this.draft.trimStart().startsWith("!")
                ? html`<div class="shell-banner">
                    <span class="shell-icon">${terminalIcon(12)}</span>
                    <span>${msg("Shell mode · runs directly without LLM")}</span>
                  </div>`
                : ""
            }
            ${
              this.attachments.length > 0
                ? html`
                    <div class="att-row">
                      ${this.attachments.map(
                        (a, i) => html`
                          <span class="att-chip">
                            ${
                              a.previewUrl
                                ? html`<img class="att-thumb" src=${a.previewUrl} alt="" />`
                                : ""
                            }
                            <span>${a.name}</span>
                            <button
                              type="button"
                              aria-label=${msg(str`Remove ${a.name}`)}
                              @click=${() => {
                                if (a.previewUrl) this.revokeAllPreviews([a]);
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
                    : msg("Ask anything… (/command, !shell, @file)")
              }
              .value=${this.draft}
              ?disabled=${closed}
              rows="1"
              @input=${this.handleInput}
              @keydown=${this.handleKeyDown}
              @paste=${this.handlePaste}
            ></textarea>
            <div class="toolbar">
              <div class="toolbar-left">
                <label
                  class="file-btn"
                  aria-label=${msg("Attach file")}
                  data-tooltip=${msg("Attach files or images. You can also drag and drop or paste with ⌘V.")}
                >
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
                  data-tooltip=${msg("Adjust the model's reasoning effort level.")}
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
                  data-tooltip=${msg("Choose how tool and shell execution permissions are approved.")}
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
                          data-tooltip=${msg("Stop the current response.")}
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
                          data-tooltip=${msg("Send message (Enter). Use Shift+Enter for a new line.")}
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
        ${this.tooltip.render()}
      </div>
    `;
  }

  static override styles = [
    controls,
    tooltipStyles,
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
        padding: 20px 20px 24px;
        display: flex;
        flex-direction: column;
        gap: 20px;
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
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 10px;
        font-size: 13.5px;
        line-height: 1.7;
        color: #e2e4e8;
      }
      .msg-user {
        align-self: flex-end;
        align-items: flex-end;
        max-width: 82%;
        gap: 6px;
      }
      .user-bubble {
        background: #232428;
        border: 1px solid rgba(255, 255, 255, 0.09);
        border-radius: 14px;
        padding: 10px 16px;
        color: #f1f2f4;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .msg-footer-user {
        justify-content: flex-end;
        padding-right: 4px;
        opacity: 0;
        transition: opacity 140ms ease;
      }
      .msg-user:hover .msg-footer-user,
      .msg-user:focus-within .msg-footer-user,
      .msg-footer-user.copied {
        opacity: 1;
      }
      .msg-footer-assistant {
        opacity: 0.72;
        transition: opacity 140ms ease;
      }
      .msg-assistant:hover .msg-footer-assistant,
      .msg-assistant:focus-within .msg-footer-assistant,
      .msg-footer-assistant.copied {
        opacity: 1;
      }
      .work-summary-static {
        font-size: 12.5px;
        color: #8b8d96;
        padding-bottom: 8px;
        margin-bottom: 4px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      }
      .msg-assistant {
        align-self: stretch;
        padding: 0 2px;
      }
      .msg-err .msg-text,
      .msg-err .msg-md {
        color: #f87171;
      }
      .msg-text {
        white-space: pre-wrap;
        word-break: break-word;
      }
      .work-summary {
        margin-bottom: 4px;
      }
      .work-toggle {
        display: flex;
        align-items: center;
        gap: 6px;
        cursor: pointer;
        font-size: 12.5px;
        color: #8b8d96;
        list-style: none;
        user-select: none;
        padding-bottom: 8px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      }
      .work-toggle::-webkit-details-marker {
        display: none;
      }
      .work-toggle:hover {
        color: #d8dce4;
      }
      .work-chev {
        font-size: 14px;
        line-height: 1;
        transition: transform 140ms ease;
      }
      .work-summary[open] > .work-toggle .work-chev {
        transform: rotate(90deg);
      }
      .work-details {
        margin-top: 8px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .work-group-head {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        font-size: 12.5px;
        color: #9aa0a6;
        padding: 3px 2px;
      }
      .work-check {
        display: inline-flex;
        color: #8b8d96;
      }
      .msg-footer {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-top: 2px;
        color: #8b8d96;
      }
      .msg-icon-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        padding: 0;
        border-radius: 6px;
        color: #8b8d96;
        background: transparent;
        border: 1px solid transparent;
      }
      .msg-icon-btn:hover {
        background: rgba(255, 255, 255, 0.07);
        color: #e8eaed;
      }
      .msg-time {
        font-size: 11.5px;
        color: #7c808a;
      }
      .msg-md {
        display: flex;
        flex-direction: column;
        gap: 12px;
        word-break: break-word;
      }
      .md-p {
        margin: 0;
        white-space: pre-wrap;
      }
      .md-h1,
      .md-h2,
      .md-h3,
      .md-h4,
      .md-h5,
      .md-h6 {
        margin: 8px 0 0;
        font-weight: 600;
        line-height: 1.4;
        color: #f3f4f6;
      }
      .md-h1 {
        font-size: 16px;
      }
      .md-h2 {
        font-size: 14.5px;
      }
      .md-h3 {
        font-size: 13.5px;
      }
      .md-h4,
      .md-h5,
      .md-h6 {
        font-size: 13px;
        color: #d8dce4;
      }
      .md-hr {
        border: none;
        border-top: 1px solid rgba(255, 255, 255, 0.12);
        margin: 4px 0;
      }
      .md-del {
        color: #9ca3af;
        text-decoration: line-through;
      }
      .md-list {
        margin: 0;
        padding-left: 20px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .md-list .md-list {
        margin-top: 4px;
      }
      .md-list li > .md-code-block {
        margin-top: 8px;
      }
      .md-task-item {
        list-style: none;
        margin-left: -20px;
        display: flex;
        align-items: flex-start;
        gap: 7px;
      }
      .md-task-check {
        margin-top: 3px;
        accent-color: #60a5fa;
        pointer-events: none;
      }
      .md-quote {
        margin: 0;
        padding: 6px 12px;
        border-left: 2.5px solid rgba(255, 255, 255, 0.22);
        background: rgba(255, 255, 255, 0.03);
        border-radius: 0 6px 6px 0;
        color: #b4b7c0;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .md-table-wrap {
        overflow-x: auto;
        border-radius: 8px;
        border: 1px solid rgba(255, 255, 255, 0.09);
        background: rgba(255, 255, 255, 0.015);
      }
      .md-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 12.5px;
      }
      .md-table th {
        background: rgba(255, 255, 255, 0.04);
        font-weight: 600;
        padding: 8px 12px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.1);
        color: #f3f4f6;
        text-align: left;
      }
      .md-table td {
        padding: 7px 12px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.06);
        color: #d8dce4;
      }
      .md-table tbody tr:last-child td {
        border-bottom: none;
      }
      .find-bar {
        position: absolute;
        top: 10px;
        right: 14px;
        z-index: 20;
      }
      ::highlight(mm-find) {
        background: rgba(250, 204, 21, 0.28);
        color: inherit;
      }
      ::highlight(mm-find-current) {
        background: rgba(59, 130, 246, 0.55);
        color: #fff;
      }
      .scroll-bottom-btn {
        align-self: center;
        margin-top: -20px;
        margin-bottom: 4px;
        z-index: 5;
        width: 32px;
        height: 32px;
        padding: 0;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: #1f222b;
        border: 1px solid rgba(255, 255, 255, 0.14);
        color: #e8eaed;
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
      }
      .scroll-bottom-btn:hover {
        background: #2a2e3a;
      }
      .inline-code {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12px;
        padding: 2px 6px;
        border-radius: 6px;
        background: #232428;
        border: 1px solid rgba(255, 255, 255, 0.12);
        color: #e6e7eb;
      }
      .md-link {
        color: #60a5fa;
        text-decoration: none;
      }
      .md-link:hover {
        text-decoration: underline;
      }
      .md-code-block {
        border-radius: 10px;
        background: #0f1117;
        border: 1px solid rgba(255, 255, 255, 0.09);
        overflow: hidden;
      }
      .md-code-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 6px 12px;
        background: rgba(255, 255, 255, 0.035);
        border-bottom: 1px solid rgba(255, 255, 255, 0.07);
        font-size: 11px;
        color: #8b8d96;
      }
      .md-code-lang {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        text-transform: lowercase;
      }
      .md-copy-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 11px;
        padding: 2px 7px;
        border-radius: 5px;
        color: #9aa0a6;
      }
      .md-copy-btn:hover {
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
      }
      .md-pre {
        margin: 0;
        padding: 12px 14px;
        overflow-x: auto;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12px;
        line-height: 1.55;
        color: #d8dce4;
      }
      .hljs-keyword,
      .hljs-selector-tag {
        color: #c084fc;
      }
      .hljs-string,
      .hljs-attr {
        color: #86efac;
      }
      .hljs-number,
      .hljs-literal {
        color: #fbbf24;
      }
      .hljs-title,
      .hljs-function {
        color: #60a5fa;
      }
      .hljs-comment {
        color: #6b7280;
        font-style: italic;
      }
      .hljs-type,
      .hljs-built_in {
        color: #67e8f9;
      }
      .thinking {
        font-size: 12.5px;
        color: #8b8d96;
        padding-left: 16px;
      }
      .thinking summary {
        display: flex;
        align-items: center;
        gap: 7px;
        padding: 3px 6px;
        border-radius: 6px;
        cursor: pointer;
        list-style: none;
      }
      .thinking summary::-webkit-details-marker {
        display: none;
      }
      .thinking summary:hover {
        background: rgba(255, 255, 255, 0.04);
        color: #c4c7ce;
      }
      .think-icon {
        display: inline-flex;
        color: #7c808a;
      }
      .thinking pre {
        white-space: pre-wrap;
        margin: 4px 0 6px 20px;
        padding: 8px 10px;
        background: rgba(255, 255, 255, 0.025);
        border-left: 2px solid rgba(255, 255, 255, 0.12);
        border-radius: 0 6px 6px 0;
        font-family: inherit;
        font-size: 12px;
        line-height: 1.55;
        color: #9aa0a6;
      }
      .tools {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding-left: 16px;
      }
      .tool {
        font-size: 12.5px;
        color: #b4b7c0;
      }
      .tool-err summary {
        color: #f87171;
      }
      .tool summary {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 3px 6px;
        border-radius: 6px;
        cursor: pointer;
        list-style: none;
      }
      .tool summary::-webkit-details-marker {
        display: none;
      }
      .tool summary:hover {
        background: rgba(255, 255, 255, 0.04);
      }
      .tool-icon {
        display: inline-flex;
        color: #7c808a;
        flex-shrink: 0;
      }
      .tool-icon.running {
        color: #fbbf24;
      }
      .tool-label {
        display: flex;
        align-items: baseline;
        gap: 6px;
        min-width: 0;
        flex: 1;
        overflow: hidden;
      }
      .tool-chev {
        margin-left: auto;
        font-size: 13px;
        color: #6b7280;
        transition: transform 140ms ease;
        flex-shrink: 0;
      }
      .tool[open] > summary .tool-chev,
      .thinking[open] > summary .tool-chev {
        transform: rotate(90deg);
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
      .composer-box.shell-mode,
      .composer-box.shell-mode:focus-within {
        border-color: rgba(52, 211, 153, 0.6);
        box-shadow:
          0 6px 24px rgba(0, 0, 0, 0.35),
          0 0 0 2px rgba(52, 211, 153, 0.15);
      }
      .composer-box.dragging {
        border-style: dashed;
        border-color: rgba(96, 165, 250, 0.75);
        background: rgba(37, 99, 235, 0.08);
      }
      .att-thumb {
        width: 22px;
        height: 22px;
        border-radius: 4px;
        object-fit: cover;
        flex-shrink: 0;
      }
      .shell-banner {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 7px 14px 0;
        font-size: 11px;
        font-weight: 500;
        color: #6ee7b7;
      }
      .shell-icon {
        display: inline-flex;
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
