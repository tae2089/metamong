import { msg } from "@lit/localize";
import { LitElement, html, type PropertyValues } from "lit";
import { onFirstLine, onLastLine } from "../lib/caret-line";
import { errorText } from "../lib/errors";
import { chevronIcon } from "../lib/icons";
import { chatStyles } from "./metamong-chat-styles";
import { filterSlashCommands, formatDuration, type ComposerMenu } from "./chat-commands";
import {
  renderChatComposer,
  renderPermissionsPanel,
  type CardRefChip,
  type ChatComposerRenderCtx,
} from "./chat-composer";
import {
  addPromptSnippet,
  applySnippetVariables,
  deletePromptSnippet,
  extractSnippetVariables,
  listPromptSnippets,
  type PromptSnippet,
} from "../lib/prompt-snippets";
import { matchesSearch } from "../lib/hangul-search";
import { renderChatMessage, type ChatMessageRenderCtx } from "./chat-message";
import "../components/metamong-find-bar";
import type { MetamongFindBar } from "../components/metamong-find-bar";
import "../components/metamong-usage-ring";
import { TooltipController, tooltipStyles } from "../components/tooltip";
import { controls } from "../lib/styles";
import { findTextRanges } from "../lib/text-find";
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
} from "../lib/wails";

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
    cardRefs: { state: true },
    queuedMessages: { state: true },
    snippets: { state: true },
    snippetTitle: { state: true },
    snippetContent: { state: true },
    expandedComposer: { state: true },
    sending: { state: true },
    error: { state: true },
    openMenu: { state: true },
    showForkMenu: { state: true },
    slashIndex: { state: true },
    slashDismissed: { state: true },
    copiedKey: { state: true },
    mentionFiles: { state: true },
    mentionIndex: { state: true },
    mentionActive: { state: true },
    hashActive: { state: true },
    hashQuery: { state: true },
    hashIndex: { state: true },
    pendingSnippet: { state: true },
    pendingSnippetValues: { state: true },
    denyReasons: { state: true },
    showScrollBottom: { state: true },
    liveElapsedSec: { state: true },
    draggingFiles: { state: true },
    findOpen: { state: true },
    findQuery: { state: true },
    findCount: { state: true },
    findIndex: { state: true },
    bookmarkedIds: { state: true },
    selectedQuote: { state: true },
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
  declare private cardRefs: CardRefChip[];
  declare private queuedMessages: string[];
  declare private snippets: PromptSnippet[];
  declare private snippetTitle: string;
  declare private snippetContent: string;
  declare private expandedComposer: boolean;
  declare private sending: boolean;
  declare private error: string;
  declare private openMenu: ComposerMenu;
  declare private showForkMenu: boolean;
  declare private slashIndex: number;
  declare private slashDismissed: boolean;
  declare private copiedKey: string;
  declare private mentionFiles: string[];
  declare private mentionIndex: number;
  declare private mentionActive: boolean;
  declare private hashActive: boolean;
  declare private hashQuery: string;
  declare private hashIndex: number;
  declare private pendingSnippet?: PromptSnippet;
  declare private pendingSnippetValues: Record<string, string>;
  declare private denyReasons: Record<string, string>;
  declare private showScrollBottom: boolean;
  declare private liveElapsedSec: number;
  declare private draggingFiles: boolean;
  declare private findOpen: boolean;
  declare private findQuery: string;
  declare private findCount: number;
  declare private findIndex: number;
  declare private bookmarkedIds: string[];
  declare private selectedQuote: string;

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
  private mentionReqSeq = 0;
  private mentionStart = -1;
  private mentionEnd = -1;
  private hashStart = -1;
  private hashEnd = -1;
  private pendingSnippetReplaceHash = false;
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
    this.cardRefs = [];
    this.queuedMessages = [];
    this.snippets = listPromptSnippets();
    this.snippetTitle = "";
    this.snippetContent = "";
    this.expandedComposer = false;
    this.sending = false;
    this.error = "";
    this.openMenu = "none";
    this.showForkMenu = false;
    this.slashIndex = 0;
    this.slashDismissed = false;
    this.copiedKey = "";
    this.mentionFiles = [];
    this.mentionIndex = 0;
    this.mentionActive = false;
    this.hashActive = false;
    this.hashQuery = "";
    this.hashIndex = 0;
    this.pendingSnippet = undefined;
    this.pendingSnippetValues = {};
    this.denyReasons = {};
    this.showScrollBottom = false;
    this.liveElapsedSec = 0;
    this.draggingFiles = false;
    this.findOpen = false;
    this.findQuery = "";
    this.findCount = 0;
    this.findIndex = -1;
    this.bookmarkedIds = [];
    this.selectedQuote = "";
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

  public focusInput(): void {
    const ta = this.renderRoot.querySelector("textarea") as HTMLTextAreaElement | null;
    ta?.focus();
  }

  /** Attaches a canvas card reference chip to the composer and focuses input. */
  public attachCardRef(ref: CardRefChip): void {
    if (!this.cardRefs.some((c) => c.id === ref.id)) {
      this.cardRefs = [...this.cardRefs, ref];
    }
    void this.updateComplete.then(() => this.focusInput());
  }

  /** Inserts a prompt template into the composer and focuses input. */
  public insertTemplate(promptText: string): void {
    this.draft = this.draft.trim() ? `${this.draft.trimEnd()}\n\n${promptText}` : promptText;
    this.saveDraftToStorage();
    void this.updateComplete.then(() => {
      this.syncTextareaHeight();
      this.focusInput();
    });
  }

  private bookmarkStorageKey(): string {
    return this.sessionId ? `metamong.chatBookmarks.${this.sessionId}` : "";
  }

  private loadBookmarksFromStorage(): void {
    const key = this.bookmarkStorageKey();
    if (!key) {
      this.bookmarkedIds = [];
      return;
    }
    try {
      const raw = localStorage.getItem(key);
      if (!raw) {
        this.bookmarkedIds = [];
        return;
      }
      const parsed: unknown = JSON.parse(raw);
      this.bookmarkedIds = Array.isArray(parsed)
        ? parsed.filter((x): x is string => typeof x === "string")
        : [];
    } catch {
      this.bookmarkedIds = [];
    }
  }

  private saveBookmarksToStorage(): void {
    const key = this.bookmarkStorageKey();
    if (!key) return;
    try {
      if (this.bookmarkedIds.length > 0) {
        localStorage.setItem(key, JSON.stringify(this.bookmarkedIds));
      } else {
        localStorage.removeItem(key);
      }
    } catch {
      // ignore storage errors
    }
  }

  private toggleBookmark(id: string): void {
    if (this.bookmarkedIds.includes(id)) {
      this.bookmarkedIds = this.bookmarkedIds.filter((x) => x !== id);
    } else {
      this.bookmarkedIds = [...this.bookmarkedIds, id];
    }
    this.saveBookmarksToStorage();
  }

  private jumpToBookmark(id: string): void {
    const el = this.renderRoot.querySelector<HTMLElement>(
      `article[data-msg-id="${CSS.escape(id)}"]`,
    );
    el?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  }

  private handleMessagesMouseUp = (): void => {
    const sel = window.getSelection?.()?.toString().trim() ?? "";
    if (sel.length >= 4 && sel.length <= 1500) {
      this.selectedQuote = sel;
    } else if (this.selectedQuote) {
      this.selectedQuote = "";
    }
  };

  private quoteSelectionInDraft(asCardRequest: boolean): void {
    const quote = this.selectedQuote.trim();
    if (!quote) return;
    const quoted = quote
      .split(/\r?\n/)
      .map((l) => `> ${l}`)
      .join("\n");
    const prompt = asCardRequest
      ? `${msg("Organize the following content into a canvas card:")}\n${quoted}\n\n`
      : `${quoted}\n\n`;
    this.selectedQuote = "";
    this.insertTemplate(prompt);
  }

  private draftStorageKey(): string {
    return this.sessionId ? `metamong.chatDraft.${this.sessionId}` : "";
  }

  private loadDraftFromStorage(): void {
    const key = this.draftStorageKey();
    if (!key) return;
    try {
      const saved = localStorage.getItem(key);
      if (saved) this.draft = saved;
    } catch {
      // ignore storage errors
    }
  }

  private saveDraftToStorage(): void {
    const key = this.draftStorageKey();
    if (!key) return;
    try {
      if (this.draft) localStorage.setItem(key, this.draft);
      else localStorage.removeItem(key);
    } catch {
      // ignore storage errors
    }
  }

  private async flushNextQueued(): Promise<void> {
    if (
      this.sending ||
      this.status === "working" ||
      this.status === "closed" ||
      this.status === "exited"
    ) {
      return;
    }
    if (this.queuedMessages.length === 0) return;
    const [next, ...rest] = this.queuedMessages;
    this.queuedMessages = rest;
    this.sending = true;
    this.scrollToBottom(true);
    try {
      await sendMessage(this.sessionId, next);
    } catch (err) {
      this.queuedMessages = [next, ...this.queuedMessages];
      this.error = errorText(err);
    } finally {
      this.sending = false;
    }
  }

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
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === ".") {
      if (this.closest("[hidden]")) return;
      if (this.status === "working") {
        e.preventDefault();
        void this.runAction(() => interruptSession(this.sessionId));
      }
      return;
    }
    if (e.key === "Escape") {
      if (this.closest("[hidden]")) return;
      if (this.openMenu !== "none" || this.showForkMenu) {
        this.openMenu = "none";
        this.showForkMenu = false;
        return;
      }
      if (this.pendingSnippet) {
        e.preventDefault();
        this.pendingSnippet = undefined;
        this.pendingSnippetValues = {};
        this.pendingSnippetReplaceHash = false;
        return;
      }
      if (
        this.findOpen ||
        this.mentionActive ||
        this.mentionFiles.length > 0 ||
        this.hashActive ||
        this.filteredSlashCommands().length > 0
      ) {
        return;
      }
      if (this.status === "working") {
        e.preventDefault();
        void this.runAction(() => interruptSession(this.sessionId));
      }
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
      this.mentionFiles = [];
      this.mentionIndex = 0;
      this.mentionActive = false;
      this.mentionStart = -1;
      this.mentionEnd = -1;
      this.hashActive = false;
      this.hashQuery = "";
      this.hashIndex = 0;
      this.hashStart = -1;
      this.hashEnd = -1;
      this.pendingSnippet = undefined;
      this.pendingSnippetValues = {};
      this.pendingSnippetReplaceHash = false;
      this.stickToBottom = true;
      this.showScrollBottom = false;
      this.promptHistory = [];
      this.cardRefs = [];
      this.queuedMessages = [];
      this.draft = "";
      this.loadDraftFromStorage();
      this.loadBookmarksFromStorage();
      this.selectedQuote = "";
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
      if (this.status === "done" || this.status === "idle") {
        void this.flushNextQueued();
      }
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

  private async handleSend(mode: "send" | "steer" | "queue" = "send"): Promise<void> {
    const raw = this.draft.trim();
    if (!raw && this.attachments.length === 0 && this.cardRefs.length === 0) return;
    if (this.status === "closed") return;

    this.error = "";
    this.mentionFiles = [];
    this.mentionActive = false;
    this.mentionStart = -1;
    this.mentionEnd = -1;
    if (raw === "/clear") {
      this.draft = "";
      this.saveDraftToStorage();
      this.resetHistoryNav();
      if (await confirmConversationClear()) {
        await this.runAction(() => clearSession(this.sessionId));
      }
      return;
    }
    if (raw === "/compact" || raw.startsWith("/compact ")) {
      const instr = raw.slice("/compact".length).trim();
      this.draft = "";
      this.saveDraftToStorage();
      this.resetHistoryNav();
      await this.runAction(() => compactSession(this.sessionId, instr));
      return;
    }
    if (raw === "/fork") {
      this.draft = "";
      this.saveDraftToStorage();
      this.resetHistoryNav();
      await this.openForkMenu();
      return;
    }
    if (raw.startsWith("!")) {
      const cmd = raw.slice(1).trim();
      if (!cmd) return;
      const prevDraft = this.draft;
      this.draft = "";
      this.saveDraftToStorage();
      this.sending = true;
      try {
        await runBash(this.sessionId, cmd);
        this.pushPromptHistory(raw);
        this.resetHistoryNav();
      } catch (err) {
        this.draft = prevDraft;
        this.saveDraftToStorage();
        this.error = errorText(err);
      } finally {
        this.sending = false;
      }
      return;
    }

    let text = raw;
    if (this.cardRefs.length > 0) {
      const refs = this.cardRefs.map((c) => c.reference).join("\n");
      text = text ? `${refs}\n\n${text}` : refs;
    }
    if (this.attachments.length > 0) {
      const lines = this.attachments.map((a) => a.path).join("\n");
      text = text ? `${text}\n\nAttached files:\n${lines}` : `Attached files:\n${lines}`;
    }

    if (mode === "queue" && this.status === "working") {
      this.queuedMessages = [...this.queuedMessages, text];
      this.draft = "";
      this.saveDraftToStorage();
      this.cardRefs = [];
      this.revokeAllPreviews(this.attachments);
      this.attachments = [];
      this.resetHistoryNav();
      return;
    }

    const prevDraft = this.draft;
    const prevAttachments = this.attachments;
    const prevCardRefs = this.cardRefs;
    this.draft = "";
    this.saveDraftToStorage();
    this.attachments = [];
    this.cardRefs = [];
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
      this.saveDraftToStorage();
      this.attachments = prevAttachments;
      this.cardRefs = prevCardRefs;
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

  private async openForkForMessage(targetUserText?: string): Promise<void> {
    try {
      const candidates = await listForkMessages(this.sessionId);
      if (targetUserText) {
        const needle = targetUserText.trim();
        const matches = candidates.filter((c) => c.text.trim() === needle);
        if (matches.length === 1) {
          await this.handleFork(matches[0].entryId);
          return;
        }
      }
      this.forkCandidates = candidates;
      this.showForkMenu = true;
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
    this.saveDraftToStorage();
    this.resetHistoryNav();
    this.slashIndex = 0;
    this.slashDismissed = false;
    this.mentionIndex = 0;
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
    const pos = target.selectionStart ?? this.draft.length;
    const beforeCaret = this.draft.slice(0, pos);
    const match = /(?:^|\s)@([^\s@]*)$/.exec(beforeCaret);
    if (match && this.status !== "closed") {
      const atIdx = beforeCaret.lastIndexOf("@");
      this.mentionStart = atIdx;
      this.mentionEnd = pos;
      this.mentionActive = true;
      const seq = ++this.mentionReqSeq;
      try {
        const files = await searchSessionFiles(this.sessionId, match[1]);
        if (seq !== this.mentionReqSeq || !this.mentionActive) return;
        this.mentionFiles = files;
      } catch {
        if (seq !== this.mentionReqSeq) return;
        this.mentionFiles = [];
      }
    } else {
      this.mentionReqSeq++;
      this.mentionActive = false;
      this.mentionFiles = [];
      this.mentionIndex = 0;
      this.mentionStart = -1;
      this.mentionEnd = -1;
    }

    const hashMatch = /(?:^|\s)#([^\s#]*)$/.exec(beforeCaret);
    if (hashMatch && !this.mentionActive && this.status !== "closed") {
      this.hashStart = beforeCaret.lastIndexOf("#");
      this.hashEnd = pos;
      this.hashQuery = hashMatch[1];
      this.hashActive = true;
      this.hashIndex = 0;
    } else {
      this.hashActive = false;
      this.hashQuery = "";
      this.hashIndex = 0;
      this.hashStart = -1;
      this.hashEnd = -1;
    }
  }

  private filteredHashSnippets(): PromptSnippet[] {
    if (!this.hashActive) return [];
    const q = this.hashQuery.trim();
    if (!q) return this.snippets;
    return this.snippets.filter((s) => matchesSearch(s.title, q) || matchesSearch(s.content, q));
  }

  private chooseSnippet(snippet: PromptSnippet, replaceHash: boolean): void {
    const vars = extractSnippetVariables(snippet.content);
    this.hashActive = false;
    this.hashQuery = "";
    this.hashIndex = 0;
    this.openMenu = "none";
    if (vars.length > 0) {
      this.pendingSnippet = snippet;
      this.pendingSnippetValues = {};
      this.pendingSnippetReplaceHash = replaceHash;
      return;
    }
    this.insertResolvedSnippet(snippet.content, replaceHash);
  }

  private insertResolvedSnippet(text: string, replaceHash: boolean): void {
    if (
      replaceHash &&
      this.hashStart >= 0 &&
      this.hashEnd >= this.hashStart &&
      this.draft[this.hashStart] === "#"
    ) {
      const head = this.draft.slice(0, this.hashStart);
      const tail = this.draft.slice(this.hashEnd);
      this.draft = `${head}${text}${tail}`;
      this.saveDraftToStorage();
      this.syncTextareaHeight();
      this.hashStart = -1;
      this.hashEnd = -1;
      this.focusInput();
      return;
    }
    this.hashStart = -1;
    this.hashEnd = -1;
    this.insertTemplate(text);
  }

  private insertMention(file: string): void {
    const insertion = `@${file} `;
    let nextCaret = -1;
    if (
      this.mentionStart >= 0 &&
      this.mentionEnd >= this.mentionStart &&
      this.draft[this.mentionStart] === "@"
    ) {
      const head = this.draft.slice(0, this.mentionStart);
      const tail = this.draft.slice(this.mentionEnd);
      this.draft = `${head}${insertion}${tail}`;
      nextCaret = head.length + insertion.length;
    } else {
      this.draft = this.draft.replace(/@[^\s@]*$/, insertion);
    }
    this.mentionReqSeq++;
    this.mentionActive = false;
    this.mentionFiles = [];
    this.mentionIndex = 0;
    this.mentionStart = -1;
    this.mentionEnd = -1;
    const ta = this.renderRoot.querySelector("textarea") as HTMLTextAreaElement | null;
    if (ta) {
      ta.focus();
      if (nextCaret >= 0) {
        void this.updateComplete.then(() => {
          ta.setSelectionRange(nextCaret, nextCaret);
        });
      }
    }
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
    return filterSlashCommands(this.commands, this.draft, this.slashDismissed);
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
    if (this.mentionActive && !e.isComposing) {
      if (e.key === "Escape") {
        e.preventDefault();
        this.mentionReqSeq++;
        this.mentionActive = false;
        this.mentionFiles = [];
        this.mentionIndex = 0;
        this.mentionStart = -1;
        this.mentionEnd = -1;
        return;
      }
      if (this.mentionFiles.length > 0) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          this.mentionIndex = (this.mentionIndex + 1) % this.mentionFiles.length;
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          this.mentionIndex =
            (this.mentionIndex - 1 + this.mentionFiles.length) % this.mentionFiles.length;
          return;
        }
        if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
          e.preventDefault();
          const chosen = this.mentionFiles[this.mentionIndex] ?? this.mentionFiles[0];
          if (chosen) this.insertMention(chosen);
          return;
        }
      }
    }

    if (this.hashActive && !e.isComposing) {
      const items = this.filteredHashSnippets();
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.hashActive = false;
        this.hashQuery = "";
        this.hashIndex = 0;
        this.hashStart = -1;
        this.hashEnd = -1;
        return;
      }
      if (items.length > 0) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          this.hashIndex = (this.hashIndex + 1) % items.length;
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          this.hashIndex = (this.hashIndex - 1 + items.length) % items.length;
          return;
        }
        if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
          e.preventDefault();
          const chosen = items[this.hashIndex] ?? items[0];
          if (chosen) this.chooseSnippet(chosen, true);
          return;
        }
      }
    }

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

  private composerCtx(working: boolean, closed: boolean, exited: boolean): ChatComposerRenderCtx {
    return {
      session: this.session,
      working,
      closed,
      exited,
      sending: this.sending,
      draft: this.draft,
      attachments: this.attachments,
      cardRefs: this.cardRefs,
      queuedMessages: this.queuedMessages,
      snippets: this.snippets,
      snippetTitle: this.snippetTitle,
      snippetContent: this.snippetContent,
      expandedComposer: this.expandedComposer,
      draggingFiles: this.draggingFiles,
      openMenu: this.openMenu,
      models: this.visibleModels(),
      showForkMenu: this.showForkMenu,
      forkCandidates: this.forkCandidates,
      slashItems: this.filteredSlashCommands(),
      slashIndex: this.slashIndex,
      mentionActive: this.mentionActive,
      mentionFiles: this.mentionFiles,
      mentionIndex: this.mentionIndex,
      hashActive: this.hashActive,
      hashSnippets: this.filteredHashSnippets(),
      hashIndex: this.hashIndex,
      pendingSnippet: this.pendingSnippet,
      pendingSnippetVars: this.pendingSnippet
        ? extractSnippetVariables(this.pendingSnippet.content)
        : [],
      pendingSnippetValues: this.pendingSnippetValues,
      permissions: this.permissions,
      denyReasons: this.denyReasons,
      onDenyReason: (id, reason) => {
        this.denyReasons = { ...this.denyReasons, [id]: reason };
      },
      onPermissionDecision: (req, decision) => void this.handlePermission(req, decision),
      onFork: (entryId) => void this.handleFork(entryId),
      onMentionHover: (idx) => {
        this.mentionIndex = idx;
      },
      onMentionSelect: (file) => this.insertMention(file),
      onHashHover: (idx) => {
        this.hashIndex = idx;
      },
      onHashSelect: (snippet) => this.chooseSnippet(snippet, true),
      onPendingSnippetVarChange: (name, value) => {
        this.pendingSnippetValues = { ...this.pendingSnippetValues, [name]: value };
      },
      onApplyPendingSnippet: () => {
        if (!this.pendingSnippet) return;
        const resolved = applySnippetVariables(
          this.pendingSnippet.content,
          this.pendingSnippetValues,
        );
        const replaceHash = this.pendingSnippetReplaceHash;
        this.pendingSnippet = undefined;
        this.pendingSnippetValues = {};
        this.pendingSnippetReplaceHash = false;
        this.insertResolvedSnippet(resolved, replaceHash);
      },
      onCancelPendingSnippet: () => {
        this.pendingSnippet = undefined;
        this.pendingSnippetValues = {};
        this.pendingSnippetReplaceHash = false;
      },
      onSlashHover: (idx) => {
        this.slashIndex = idx;
      },
      onSlashSelect: (cmd) => this.selectSlashCommand(cmd),
      onFiles: (files) => void this.handleFiles(files),
      onRemoveAttachment: (idx) => {
        this.revokeAllPreviews([this.attachments[idx]]);
        this.attachments = this.attachments.filter((_, j) => j !== idx);
      },
      onRemoveCardRef: (id) => {
        this.cardRefs = this.cardRefs.filter((c) => c.id !== id);
      },
      onRemoveQueued: (idx) => {
        this.queuedMessages = this.queuedMessages.filter((_, j) => j !== idx);
      },
      onMoveQueued: (idx, delta) => {
        const target = idx + delta;
        if (target < 0 || target >= this.queuedMessages.length) return;
        const next = [...this.queuedMessages];
        const [item] = next.splice(idx, 1);
        next.splice(target, 0, item);
        this.queuedMessages = next;
      },
      onEditQueued: (idx) => {
        const item = this.queuedMessages[idx];
        if (item === undefined) return;
        this.queuedMessages = this.queuedMessages.filter((_, j) => j !== idx);
        this.draft = this.draft ? `${this.draft}\n${item}` : item;
        this.saveDraftToStorage();
        this.syncTextareaHeight();
        this.focusInput();
      },
      onSteerQueued: (idx) => {
        const item = this.queuedMessages[idx];
        if (!item || !this.sessionId || this.status !== "working") return;
        this.queuedMessages = this.queuedMessages.filter((_, j) => j !== idx);
        void steerSession(this.sessionId, item).catch((err) => {
          this.error = errorText(err);
        });
      },
      onSelectSnippet: (snippet) => {
        this.chooseSnippet(snippet, false);
      },
      onSnippetTitleChange: (val) => {
        this.snippetTitle = val;
      },
      onSnippetContentChange: (val) => {
        this.snippetContent = val;
      },
      onAddSnippet: () => {
        if (!this.snippetTitle.trim() || !this.snippetContent.trim()) return;
        addPromptSnippet(this.snippetTitle, this.snippetContent);
        this.snippets = listPromptSnippets();
        this.snippetTitle = "";
        this.snippetContent = "";
      },
      onDeleteSnippet: (id) => {
        deletePromptSnippet(id);
        this.snippets = listPromptSnippets();
      },
      onToggleExpandComposer: () => {
        this.expandedComposer = !this.expandedComposer;
      },
      onSetDraggingFiles: (dragging) => {
        this.draggingFiles = dragging;
      },
      onInput: (e) => void this.handleInput(e),
      onKeyDown: (e) => this.handleKeyDown(e),
      onPaste: (e) => this.handlePaste(e),
      onToggleMenu: (menu) => {
        if (menu === "none") {
          this.openMenu = "none";
          return;
        }
        this.openMenu = this.openMenu === menu ? "none" : menu;
        if (this.openMenu === "model" && this.models.length === 0) {
          void this.refreshCatalogs(this.sessionId);
        }
      },
      onSelectModel: (provider, modelId) => void this.handleSelectModel(provider, modelId),
      onSelectThinking: (level) => void this.handleSelectThinking(level),
      onSelectPermissionMode: (mode) => void this.handleSelectPermissionMode(mode),
      onSend: (mode) => void this.handleSend(mode),
      onStop: () => void this.runAction(() => interruptSession(this.sessionId)),
    };
  }

  override render() {
    const working = this.status === "working";
    const closed = this.status === "closed";
    const exited = this.status === "exited" || closed;
    const composer = this.composerCtx(working, closed, exited);
    const bookmarkedSet = new Set(this.bookmarkedIds);
    const bookmarkedMessages = this.messages.filter((m) => bookmarkedSet.has(m.id));
    const msgCtx: ChatMessageRenderCtx = {
      messages: this.messages,
      copiedKey: this.copiedKey,
      liveElapsedSec: this.liveElapsedSec,
      bookmarkedIds: bookmarkedSet,
      onCopy: (k, text) => void this.copyText(k, text),
      onOpenURL: (url) => void openURL(url),
      onForkMessage: (userText) => void this.openForkForMessage(userText),
      onToggleBookmark: (id) => this.toggleBookmark(id),
      onScrollTop: () => {
        const scroller = this.renderRoot.querySelector(".messages");
        scroller?.scrollTo({ top: 0, behavior: "smooth" });
      },
    };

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
        ${
          bookmarkedMessages.length > 0
            ? html`<div
                class="bookmark-bar"
                role="navigation"
                aria-label=${msg("Bookmarked messages")}
              >
                <span class="bookmark-bar-label">★ ${bookmarkedMessages.length}</span>
                <div class="bookmark-chips">
                  ${bookmarkedMessages.map(
                    (m) => html`
                      <button
                        type="button"
                        class="bookmark-chip"
                        @click=${() => this.jumpToBookmark(m.id)}
                      >
                        ${(m.text || m.role).replace(/\s+/g, " ").slice(0, 36)}
                      </button>
                    `,
                  )}
                </div>
              </div>`
            : ""
        }
        <div
          class="messages"
          role="log"
          aria-live="polite"
          @scroll=${this.handleMessagesScroll}
          @mouseup=${this.handleMessagesMouseUp}
        >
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
              : this.messages.map((m, idx) => renderChatMessage(m, idx, msgCtx))
          }
          ${
            working
              ? html`<div class="working-indicator">
                  <span class="pulse-dot" aria-hidden="true"></span>
                  <span>
                    ${
                      this.liveElapsedSec > 0
                        ? `${msg("Pi is working…")} ${formatDuration(this.liveElapsedSec * 1000)}`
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
        ${
          this.selectedQuote
            ? html`<div class="selection-bar" role="toolbar" aria-label=${msg("Selection actions")}>
                <span class="selection-preview">${this.selectedQuote.slice(0, 60)}</span>
                <button type="button" @click=${() => this.quoteSelectionInDraft(false)}>
                  ${msg("Quote & ask")}
                </button>
                <button type="button" @click=${() => this.quoteSelectionInDraft(true)}>
                  ${msg("Turn into card")}
                </button>
                <button
                  type="button"
                  aria-label=${msg("Dismiss selection")}
                  @click=${() => {
                    this.selectedQuote = "";
                  }}
                >
                  ×
                </button>
              </div>`
            : ""
        }
        ${renderPermissionsPanel(composer)}
        ${this.error ? html`<div class="err-bar" role="alert">${this.error}</div>` : ""}
        ${renderChatComposer(composer)} ${this.tooltip.render()}
      </div>
    `;
  }

  static override styles = [controls, tooltipStyles, chatStyles];
}

customElements.define("metamong-chat", MetamongChat);
