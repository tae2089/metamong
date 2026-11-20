import { LitElement, css, html, type PropertyValues } from "lit";
import { diffLines } from "diff";
import { repeat } from "lit/directives/repeat.js";
import { keyed } from "lit/directives/keyed.js";
import { highlightCode } from "./chat-code";
import { checkIcon, copyIcon, newTabIcon } from "./icons";
import { controls } from "./styles";
import type { WaitingForm } from "./metamong-canvas";
import {
  answerQuestion,
  listCommandCatalog,
  listSubagents,
  listSubagentMessages,
  searchSessionFiles,
  listMessages,
  interruptSession,
  listPermissions,
  onChatMessages,
  onPermissionsChanged,
  resolvePermission,
  sendMessage,
  type ChatBatch,
  type ChatMessage,
  type PermissionRequest,
  type SessionStatus,
  type SessionUsage,
} from "./wails";

const slashCommands = [
  {
    name: "/model",
    label: "모델 변경",
    description: "이 대화에서 사용할 Claude 모델 선택",
    event: "open-model",
  },
  {
    name: "/mcp",
    label: "MCP 연결 상태",
    description: "서버 목록과 연결 상태 확인",
    event: "open-mcp",
  },
  {
    name: "/effort",
    label: "추론 수준",
    description: "Claude 추론 수준 선택",
    event: "open-model",
  },
  {
    name: "/permissions",
    label: "권한 모드",
    description: "Claude에서 현재 세션의 권한 모드 선택",
    event: "open-permission-modes",
  },
  { name: "/stop", label: "응답 중단", description: "현재 Claude 작업 중단", event: "stop" },
  {
    name: "/compact",
    label: "대화 요약",
    description: "현재 대화의 컨텍스트 압축",
    event: "compact",
  },
  { name: "/clear", label: "대화 초기화", description: "이 탭에서 새 대화 시작", event: "clear" },
  {
    name: "/rewind",
    label: "대화 되감기",
    description: "Claude에서 복원할 메시지와 범위 선택",
    event: "open-rewind",
  },
  {
    name: "/context",
    label: "컨텍스트 사용량",
    description: "Claude의 현재 대화 사용량 확인",
    event: "open-context",
  },
  {
    name: "/usage",
    label: "계정 사용량",
    description: "Claude 계정의 사용량과 한도 확인",
    event: "open-usage",
  },
  {
    name: "/fast",
    label: "빠른 모드",
    description: "Claude의 빠른 모드 메뉴 열기",
    event: "open-fast",
  },
  { name: "/plan", label: "계획 모드", description: "Claude의 계획 모드 선택", event: "plan" },
  { name: "/resume", label: "이전 대화", description: "저장된 세션 선택", event: "resume-session" },
  {
    name: "/fork",
    label: "대화 분기",
    description: "이 대화를 새 세션에서 이어가기",
    event: "fork-session",
  },
  {
    name: "/new",
    label: "새 대화",
    description: "현재 대화를 유지하고 새 세션 열기",
    event: "new-session",
  },
  {
    name: "/terminal",
    label: "터미널 열기",
    description: "같은 세션의 Claude 터미널 보기",
    event: "show-terminal",
  },
  {
    name: "/canvas",
    label: "캔버스 보기 전환",
    description: "넓은 대화 보기와 캔버스 함께 보기 전환",
    event: "toggle-canvas",
  },
] as const;

type AppCommand = (typeof slashCommands)[number];
type QueuedDraft = { id: number; text: string; receiptId?: string };
type Completion =
  | AppCommand
  | {
      name: string;
      label: string;
      description: string;
      kind: "command" | "skill" | "file";
    };

function completionGroup(entry: Completion) {
  if (!("kind" in entry)) return "메타몽 명령";
  switch (entry.kind) {
    case "skill":
      return "스킬";
    case "command":
      return "Claude 명령";
    case "file":
      return "파일";
  }
}

/**
 * Conversation view of one session (spec §4.6). Messages come from the
 * transcript; known ids update in place, new ids append. Text is drawn as text.
 */
export class MetamongChat extends LitElement {
  static override properties = {
    usage: { attribute: false },
    receivedPromptId: { type: String },
    completedPromptId: { type: String },
    completedPromptFailed: { type: Boolean },
    subagentPolling: { type: Boolean },
    sessionId: { attribute: false },
    status: { attribute: false },
    canFork: { type: Boolean, attribute: "can-fork" },
    messages: { state: true },
    draft: { state: true },
    sendError: { state: true },
    sending: { state: true },
    loadError: { state: true },
    permissions: { state: true },
    permissionFeedback: { state: true },
    deciding: { state: true },
    waitingForms: { attribute: false },
    commandIndex: { state: true },
    commandsDismissed: { state: true },
    commandsOpen: { state: true },
    interrupting: { state: true },
    copiedAnswer: { state: true },
  };

  /** The session this view belongs to. Set before connecting. */
  declare sessionId: string;
  declare usage?: SessionUsage;
  declare receivedPromptId: string;
  declare completedPromptId: string;
  declare completedPromptFailed: boolean;
  declare subagentPolling: boolean;
  declare status: SessionStatus;
  declare canFork: boolean;
  declare messages: ChatMessage[];
  declare draft: string;
  declare sendError: string;
  declare sending: boolean;
  /** Why the current conversation could not be loaded; empty otherwise. */
  declare loadError: string;
  declare permissions: PermissionRequest[];
  declare permissionFeedback: string;
  declare deciding: boolean;
  declare waitingForms: WaitingForm[];
  declare commandIndex: number;
  declare commandsDismissed: boolean;
  declare commandsOpen: boolean;
  declare interrupting: boolean;
  /** The answer just copied and whether the copy worked; undefined otherwise. */
  declare copiedAnswer?: { id: string; ok: boolean };
  private permissionLoad = 0;
  private unsubscribePermissions?: () => void;
  private unsubscribe?: () => void;
  /** Counts loads so only the latest one applies its result. */
  private loadSeq = 0;
  /** True when a replace batch arrived during the latest load. */
  private replacedDuringLoad = false;
  private pendingMessages: {
    id: number;
    text: string;
    known: Set<string>;
    receiptId: string;
    state: "sending" | "waiting" | "unknown" | "received";
  }[] = [];
  private nextSend = 0;
  private sendTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private failedDraft = "";
  private queuedDrafts: QueuedDraft[] = [];
  private nextQueuedDraft = 0;
  private awaitingQueuedCompletion = "";
  private following = true;
  private unseenMessages = 0;
  private searching = false;
  private subagentIDs: string[] = [];
  private selectedSubagent = "";
  private subagentMessages: ChatMessage[] = [];
  private subagentStatus = "";
  private subagentRequest = 0;
  private subagentTimer?: ReturnType<typeof setTimeout>;
  private subagentPanelOpen = false;
  private search = "";
  private searchIndex = 0;

  private get draftKey() {
    return `metamong.chat.draft.${this.sessionId}`;
  }

  private get queueKey() {
    return `metamong.chat.queue.${this.sessionId}`;
  }

  private saveQueuedDrafts() {
    if (this.sessionId) {
      try {
        if (this.queuedDrafts.length || this.awaitingQueuedCompletion) {
          localStorage.setItem(
            this.queueKey,
            JSON.stringify({
              drafts: this.queuedDrafts.map(({ text, receiptId }) => ({ text, receiptId })),
              awaitingCompletion: this.awaitingQueuedCompletion,
            }),
          );
        } else {
          localStorage.removeItem(this.queueKey);
        }
      } catch {
        // The current view still holds the queue.
      }
    }
    this.requestUpdate();
  }

  override willUpdate(changed: PropertyValues) {
    if (
      this.awaitingQueuedCompletion &&
      this.awaitingQueuedCompletion === this.completedPromptId &&
      this.completedPromptFailed
    ) {
      this.sendError =
        "이전 대기 메시지의 Claude 응답이 실패했습니다. 남은 메시지는 직접 보낼 수 있습니다.";
    }
    if (
      this.awaitingQueuedCompletion &&
      (this.status === "exited" || this.awaitingQueuedCompletion === this.completedPromptId)
    ) {
      this.awaitingQueuedCompletion = "";
      this.saveQueuedDrafts();
    }
    if (changed.has("receivedPromptId") && this.receivedPromptId) {
      this.confirmQueued(this.receivedPromptId);
      const pending = this.pendingMessages.find(
        ({ receiptId }) => receiptId === this.receivedPromptId,
      );
      if (pending) {
        clearTimeout(this.sendTimers.get(pending.id));
        this.sendTimers.delete(pending.id);
        pending.state = "received";
      }
    }
    if (this.status === "exited") {
      const unconfirmed = this.queuedDrafts.find(({ receiptId }) => receiptId);
      if (unconfirmed) {
        const pending = this.pendingMessages.find(
          ({ receiptId }) => receiptId === unconfirmed.receiptId,
        );
        if (pending) this.removePending(pending.id);
        unconfirmed.receiptId = undefined;
        this.sendError =
          "Claude가 종료되어 대기 메시지의 수신 여부를 확인하지 못했습니다. 대화 기록을 확인한 뒤 다시 보내세요.";
        this.saveQueuedDrafts();
      }
    }
  }

  override updated(changed: PropertyValues) {
    if (changed.has("subagentPolling")) {
      if (this.subagentPolling) this.scheduleSubagentRefresh();
      else this.stopSubagentRefresh();
    }
    if ((changed.has("draft") || changed.has("sending")) && this.sessionId) {
      try {
        const recoverable =
          this.draft ||
          this.pendingMessages.find(
            ({ state, receiptId }) =>
              state === "sending" &&
              !this.queuedDrafts.some((queued) => queued.receiptId === receiptId),
          )?.text;
        if (recoverable) localStorage.setItem(this.draftKey, recoverable);
        else localStorage.removeItem(this.draftKey);
      } catch {
        // The composer still works in memory.
      }
    }
    if (this.following) this.scrollToLatest();
  }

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
        padding: 24px clamp(12px, 3.5%, 28px);
        overflow-y: auto;
        display: grid;
        gap: 14px;
        align-content: start;
      }
      li {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        padding: 8px 12px;
        border-radius: var(--mm-radius);
        max-width: min(100%, 72ch);
        box-sizing: border-box;
        line-height: 1.6;
      }
      .history-controls,
      .code-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
      }
      .history-controls {
        padding: 4px 12px;
      }
      li[data-chat-id] {
        white-space: normal;
      }
      .message-text {
        white-space: pre-wrap;
      }
      .message-text .code-block {
        white-space: normal;
      }
      .answer-actions {
        display: flex;
        gap: 2px;
        margin-top: 4px;
      }
      .queued-drafts {
        max-height: 28vh;
        overflow: auto;
        padding: 4px 12px;
      }
      .queued-drafts textarea {
        box-sizing: border-box;
        width: 100%;
      }
      li.user > small {
        display: block;
        opacity: 0.8;
      }
      .code-block {
        margin: 8px 0;
        min-width: 0;
      }
      .code-block pre {
        overflow: auto;
        white-space: pre;
        margin: 4px 0;
      }
      .code-block pre.wrapped {
        white-space: pre-wrap;
      }
      .edit-diff {
        display: block;
        overflow: auto;
        white-space: pre;
      }
      .edit-diff code {
        display: block;
        min-width: max-content;
      }
      .diff-added {
        background: light-dark(#e6f6eb, #183623);
        color: light-dark(#116329, #a5d6a7);
      }
      .diff-removed {
        background: light-dark(#ffebe9, #482220);
        color: light-dark(#a40e26, #ffd2cf);
      }
      .image-preview {
        display: inline-block;
        max-width: 100%;
        vertical-align: middle;
      }
      .image-preview img {
        display: block;
        max-width: 100%;
        max-height: 50vh;
        margin-top: 6px;
        object-fit: contain;
      }
      .hljs-keyword,
      .hljs-selector-tag,
      .hljs-literal {
        color: light-dark(#6639ad, #d2a8ff);
      }
      .hljs-string,
      .hljs-attr,
      .hljs-regexp {
        color: light-dark(#116329, #a5d6a7);
      }
      .hljs-number,
      .hljs-built_in,
      .hljs-title {
        color: light-dark(#0550ae, #79c0ff);
      }
      .hljs-comment {
        opacity: 0.72;
        font-style: italic;
      }
      li.user {
        justify-self: end;
        background: var(--mm-accent-soft);
        max-width: 85%;
      }
      li.assistant {
        justify-self: start;
        padding: 2px 0 2px 12px;
        border-left: 2px solid var(--mm-border-strong);
        border-radius: 0;
      }
      li.tool {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        font-size: 12px;
        color: var(--mm-muted);
        padding: 1px 8px;
        background: transparent;
      }
      li.tool summary {
        cursor: pointer;
      }
      li.activity {
        padding: 3px 8px;
        border-left: 2px solid var(--mm-accent);
        color: var(--mm-muted);
        font-size: 12px;
      }
      .activity summary {
        cursor: pointer;
      }
      .activity ul {
        list-style: none;
        padding: 4px 0 0;
      }
      li.tool.failed {
        color: var(--mm-danger);
      }
      form {
        display: grid;
        gap: 8px;
        padding: 8px clamp(12px, 3.5%, 28px) 16px;
      }
      .composer {
        display: grid;
        gap: 6px;
        padding: 8px 10px;
        background: var(--mm-surface);
        border: 1px solid var(--mm-border-strong);
        border-radius: 14px;
      }
      .commands {
        max-height: 160px;
        overflow: auto;
        padding: 4px;
        border: 1px solid var(--mm-border);
        border-radius: 10px;
        background: var(--mm-pane);
      }
      .commands button {
        display: grid;
        gap: 2px;
        width: 100%;
        padding: 6px 8px;
        text-align: start;
      }
      .commands button[aria-selected="true"] {
        background: var(--mm-accent-soft);
      }
      .commands small {
        color: var(--mm-muted);
      }
      .composer:focus-within {
        border-color: var(--mm-accent);
      }
      textarea {
        resize: none;
        min-height: 40px;
        font: inherit;
        color: inherit;
        background: transparent;
        border: 0;
        padding: 4px 2px;
      }
      textarea:focus {
        outline: none;
      }
      .composer-actions {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        color: var(--mm-muted);
        font-size: 11px;
      }
      .composer-actions button {
        flex: none;
        border-radius: 9px;
      }
      .composer-send {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-inline-start: auto;
      }
      li.assistant code {
        padding: 1px 4px;
        border-radius: 4px;
        background: var(--mm-surface);
        font-family: ui-monospace, monospace;
      }
      .error {
        color: var(--mm-danger);
        font-size: 12px;
      }
      .load {
        margin: 0;
        padding: 8px 16px;
      }
      .permission {
        margin: 8px 16px;
        padding: 12px;
        border: 1px solid var(--mm-border);
        border-radius: 8px;
      }
      .permission pre {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        direction: ltr;
        unicode-bidi: isolate;
      }
      .permission fieldset {
        min-width: 0;
        margin: 0 0 8px;
        border: 1px solid var(--mm-border);
        border-radius: 6px;
      }
      .permission label {
        display: flex;
        align-items: baseline;
        gap: 6px;
        padding: 4px 0;
        overflow-wrap: anywhere;
      }
    `,
  ];

  constructor() {
    super();
    this.sessionId = "";
    this.receivedPromptId = "";
    this.completedPromptId = "";
    this.completedPromptFailed = false;
    this.subagentPolling = true;
    this.status = "idle";
    this.messages = [];
    this.draft = "";
    this.sendError = "";
    this.sending = false;
    this.loadError = "";
    this.permissions = [];
    this.permissionFeedback = "";
    this.deciding = false;
    this.waitingForms = [];
    this.commandIndex = 0;
    this.commandsDismissed = false;
    this.commandsOpen = false;
    this.interrupting = false;
  }

  override connectedCallback() {
    super.connectedCallback();
    if (!this.hasUpdated && this.sessionId) {
      try {
        this.draft = localStorage.getItem(this.draftKey) ?? "";
        let saved: unknown = JSON.parse(localStorage.getItem(this.queueKey) ?? "[]");
        if (saved && typeof saved === "object" && "drafts" in saved) {
          if ("awaitingCompletion" in saved && typeof saved.awaitingCompletion === "string") {
            this.awaitingQueuedCompletion = saved.awaitingCompletion;
          }
          saved = saved.drafts;
        }
        if (Array.isArray(saved)) {
          for (const value of saved as unknown[]) {
            if (typeof value === "string") {
              this.queuedDrafts.push({ id: ++this.nextQueuedDraft, text: value });
            } else if (
              value &&
              typeof value === "object" &&
              "text" in value &&
              typeof value.text === "string"
            ) {
              const receiptId =
                "receiptId" in value && typeof value.receiptId === "string"
                  ? value.receiptId
                  : undefined;
              this.queuedDrafts.push({ id: ++this.nextQueuedDraft, text: value.text, receiptId });
            }
          }
        }
      } catch {
        // Storage may be unavailable.
      }
    }
    this.unsubscribe = onChatMessages((sessionId, batch) => {
      if (sessionId === this.sessionId) this.apply(batch);
    });
    void this.load();
    this.unsubscribePermissions = onPermissionsChanged((sessionId) => {
      if (sessionId === this.sessionId) void this.refreshPermissions();
    });
    void this.refreshPermissions();
  }

  override disconnectedCallback() {
    this.stopSubagentRefresh();
    for (const timer of this.sendTimers.values()) clearTimeout(timer);
    this.sendTimers.clear();
    this.permissionLoad++;
    this.unsubscribePermissions?.();
    this.unsubscribePermissions = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    super.disconnectedCallback();
  }

  private async refreshPermissions() {
    const load = ++this.permissionLoad;
    try {
      const permissions = await listPermissions(this.sessionId);
      if (this.permissionLoad !== load || !this.isConnected) return;
      if (this.permissions.length && !permissions.length && !this.deciding) {
        this.permissionFeedback = "권한 요청이 종료됐습니다. 필요한 경우 터미널에서 확인하세요.";
      }
      this.permissions = permissions;
    } catch {
      if (this.permissionLoad === load && this.isConnected) {
        this.permissions = [];
        this.permissionFeedback = "권한 요청을 불러올 수 없습니다. 터미널에서 확인하세요.";
      }
    }
  }

  private async decide(requestId: string, decision: "allow" | "deny" | Record<string, string[]>) {
    if (this.deciding || !this.permissions.some(({ id }) => id === requestId)) return;
    this.deciding = true;
    this.permissionFeedback = "";
    try {
      if (typeof decision === "string") {
        await resolvePermission(this.sessionId, requestId, decision);
        this.permissionFeedback =
          decision === "allow" ? "허용 응답을 보냈습니다." : "거절 응답을 보냈습니다.";
      } else {
        await answerQuestion(this.sessionId, requestId, decision);
        this.permissionFeedback = "선택한 답변을 보냈습니다.";
      }
    } catch {
      this.permissionFeedback = "권한 결정을 전달하지 못했습니다. 터미널에서 확인하세요.";
    } finally {
      await this.refreshPermissions();
      this.deciding = false;
    }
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
    for (const message of batch.messages) {
      if (message.role !== "user" || message.kind !== "text") continue;
      const match = this.pendingMessages.find(
        (pending) =>
          !pending.known.has(message.id) &&
          comparableText(pending.text) === comparableText(message.text),
      );
      if (match) {
        this.confirmQueued(match.receiptId);
        this.removePending(match.id);
      }
    }
    if (batch.replace) {
      this.unseenMessages = 0;
      this.replacedDuringLoad = true;
      // The whole conversation arrived, so nothing is missing any more.
      this.loadError = "";
      this.messages = [...batch.messages];
      return;
    }
    const next = [...this.messages];
    for (const m of batch.messages) {
      const i = next.findIndex((x) => x.id === m.id);
      if (i === -1) {
        next.push(m);
        if (!this.following && m.kind === "text") this.unseenMessages++;
      } else next[i] = m;
    }
    this.messages = next;
  }

  private removePending(id: number) {
    const timer = this.sendTimers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    this.sendTimers.delete(id);
    this.pendingMessages = this.pendingMessages.filter((pending) => pending.id !== id);
    this.requestUpdate();
  }

  private scrollToLatest() {
    const list = this.renderRoot.querySelector("ol");
    if (list) list.scrollTop = list.scrollHeight;
  }

  private followLatest() {
    this.following = true;
    this.unseenMessages = 0;
    this.scrollToLatest();
    this.requestUpdate();
  }

  private onTranscriptScroll(event: Event) {
    const list = event.currentTarget as HTMLElement;
    const following = list.scrollHeight - list.scrollTop - list.clientHeight < 32;
    if (following === this.following) return;
    this.following = following;
    if (following) this.unseenMessages = 0;
    this.requestUpdate();
  }

  private get searchResults() {
    const query = this.search.trim().toLocaleLowerCase();
    return query
      ? this.messages.filter(
          (message) => message.kind === "text" && message.text.toLocaleLowerCase().includes(query),
        )
      : [];
  }

  private findMessage(offset: number) {
    const results = this.searchResults;
    if (!results.length) return;
    this.searchIndex = (this.searchIndex + offset + results.length) % results.length;
    const id = results[this.searchIndex].id;
    this.following = false;
    Array.from(this.renderRoot.querySelectorAll<HTMLElement>("[data-chat-id]"))
      .find((element) => element.dataset.chatId === id)
      ?.scrollIntoView?.({ block: "center" });
    this.requestUpdate();
  }

  focusComposer() {
    this.renderRoot.querySelector("textarea")?.focus();
  }

  private onInput(e: Event) {
    this.draft = (e.target as HTMLTextAreaElement).value;
    this.commandIndex = 0;
    this.commandsDismissed = false;
    this.commandsOpen = false;
    this.loadCompletions();
  }

  private completions: Completion[] = [];
  private completionRequest = 0;
  private completionError = "";

  private get fileQuery() {
    return /(?:^|\s)@([a-z0-9_./-]*)$/iu.exec(this.draft)?.[1];
  }

  private openFileSearch() {
    this.draft += this.draft && !/\s$/u.test(this.draft) ? " @" : "@";
    this.commandIndex = 0;
    this.commandsOpen = false;
    this.commandsDismissed = false;
    this.loadCompletions();
    const editor = this.renderRoot.querySelector("textarea");
    void this.updateComplete.then(() => {
      editor?.focus();
      editor?.setSelectionRange(this.draft.length, this.draft.length);
    });
  }

  private loadCompletions() {
    const request = ++this.completionRequest;
    const sessionId = this.sessionId;
    const file = this.fileQuery;
    this.completions = [];
    this.completionError = "";
    if (this.status === "exited") return;
    const query = this.commandsOpen ? "" : this.draft.slice(1).toLowerCase();
    const result: Promise<Completion[]> | undefined =
      this.commandsOpen || /^\/[\p{L}\p{N}_:-]*$/u.test(this.draft)
        ? listCommandCatalog(sessionId).then((rows) =>
            rows
              .filter(
                ({ name }) =>
                  !slashCommands.some((entry) => entry.name === "/" + name.toLowerCase()),
              )
              .filter(
                ({ name, description }) =>
                  this.commandsOpen ||
                  name.toLowerCase().includes(query) ||
                  description?.toLowerCase().includes(query),
              )
              .map(({ name, description, kind }) => ({
                name: "/" + name,
                label: kind === "skill" ? "스킬" : "Claude 명령",
                description: description ? `로컬에서 발견 · ${description}` : "로컬에서 발견",
                kind: kind === "skill" ? "skill" : "command",
              })),
          )
        : file === undefined
          ? undefined
          : searchSessionFiles(sessionId, file).then((paths) =>
              paths.map((path) => ({
                name: "@" + path,
                label: "파일",
                description: "",
                kind: "file",
              })),
            );
    void result?.then(
      (entries) => {
        if (request !== this.completionRequest || sessionId !== this.sessionId) return;
        this.completions = [
          ...entries.filter((entry) => !("kind" in entry) || entry.kind !== "skill"),
          ...entries.filter((entry) => "kind" in entry && entry.kind === "skill"),
        ];
        this.requestUpdate();
      },
      () => {
        if (request !== this.completionRequest || sessionId !== this.sessionId) return;
        this.completionError =
          file === undefined
            ? "Claude 명령 목록을 불러올 수 없습니다."
            : "파일 목록을 불러올 수 없습니다.";
        this.requestUpdate();
      },
    );
  }

  private get commandMatches() {
    if (this.commandsDismissed && !this.commandsOpen) return [];
    if (this.commandsOpen) return [...slashCommands, ...this.completions];
    if (this.fileQuery !== undefined)
      return this.completions.filter((entry) => "kind" in entry && entry.kind === "file");
    if (!/^\/[\p{L}\p{N}_:-]*$/u.test(this.draft)) return [];
    const query = this.draft.slice(1).toLowerCase();
    return [
      ...slashCommands.filter(
        ({ name, label }) => name.slice(1).startsWith(query) || label.includes(query),
      ),
      ...this.completions,
    ];
  }

  private commandUnavailable(command: Completion): string {
    switch (command.name) {
      case "/fork":
        return this.canFork &&
          (this.status === "idle" || this.status === "done" || this.status === "exited") &&
          !this.waitingForms.length
          ? ""
          : "응답이 완료된 대화 기록이 필요합니다";
      case "/stop":
        return this.status === "working" || this.status === "blocked"
          ? this.interrupting || this.deciding
            ? "현재 요청 처리 중"
            : ""
          : "중단할 응답이 없습니다";
      case "/canvas":
        return this.waitingForms.length ? "대기 중인 캔버스 폼이 있습니다" : "";
      case "/mcp":
      case "/permissions":
        return this.status === "exited" ? "세션을 다시 열어 주세요" : "";
      case "/rewind":
      case "/compact":
      case "/clear":
      case "/plan":
      case "/context":
      case "/usage":
      case "/fast":
        return (this.status === "idle" || this.status === "done") &&
          !this.waitingForms.length &&
          !this.permissions.length
          ? ""
          : "Claude 응답과 확인 요청을 먼저 마쳐 주세요";
      default:
        return "";
    }
  }

  private async runCommand(command: Completion) {
    if (this.commandUnavailable(command)) return;
    this.commandsDismissed = true;
    if ("kind" in command) {
      if (command.kind === "file") {
        const query = this.fileQuery;
        if (query === undefined) return;
        this.draft = this.draft.slice(0, -(query.length + 1)) + command.name + " ";
      } else {
        this.draft = command.name + " " + (this.commandsOpen ? this.draft : "");
      }
      this.commandsOpen = false;
      this.renderRoot.querySelector("textarea")?.focus();
      return;
    }
    if (!this.commandsOpen) this.draft = "";
    this.commandsOpen = false;
    if (command.name === "/stop") {
      await this.interrupt();
    } else {
      this.dispatchEvent(new CustomEvent(command.event));
    }
  }

  private toggleCommands() {
    if (this.commandMatches.length) {
      this.commandsOpen = false;
      this.commandsDismissed = true;
      return;
    }
    this.commandIndex = 0;
    this.commandsOpen = true;
    this.loadCompletions();
    this.renderRoot.querySelector("textarea")?.focus();
  }

  private onKeydown(e: KeyboardEvent) {
    if (e.isComposing) return;
    const matches = this.commandMatches;
    if (matches.length && !e.shiftKey) {
      switch (e.key) {
        case "ArrowDown":
        case "ArrowUp":
          e.preventDefault();
          this.commandIndex =
            (this.commandIndex + (e.key === "ArrowDown" ? 1 : -1) + matches.length) %
            matches.length;
          void this.updateComplete.then(() =>
            this.renderRoot
              .querySelector('[role="option"][aria-selected="true"]')
              ?.scrollIntoView?.({ block: "nearest" }),
          );
          return;
        case "Escape":
          e.preventDefault();
          this.commandsOpen = false;
          this.commandsDismissed = true;
          return;
        case "Enter": {
          e.preventDefault();
          const selected = matches[this.commandIndex];
          if (selected) void this.runCommand(selected);
          return;
        }
      }
    }
    // Enter during IME composition confirms the composed text (Korean input).
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    void this.send();
  }

  private onSubmit(e: Event) {
    e.preventDefault();
    void this.send();
  }

  private get canSend() {
    const command = this.selectedCommand;
    if (command) return !this.commandUnavailable(command);
    return this.canSubmitText && this.draft.trim() !== "";
  }

  private get canSubmitText() {
    return (
      !this.sending &&
      !this.pendingMessages.some(({ state }) => state === "waiting") &&
      this.status !== "blocked" &&
      this.status !== "exited" &&
      !this.permissions.length &&
      !this.waitingForms.length
    );
  }

  private canSendQueued(text: string) {
    return (
      this.canSubmitText &&
      !this.awaitingQueuedCompletion &&
      (this.status === "idle" || this.status === "done") &&
      isQueueableText(text)
    );
  }

  private queueDraft() {
    if (this.status !== "working" || !isQueueableText(this.draft)) return;
    this.queuedDrafts.push({ id: ++this.nextQueuedDraft, text: this.draft });
    this.draft = "";
    this.commandsOpen = false;
    this.commandsDismissed = true;
    this.saveQueuedDrafts();
  }

  private moveQueuedDraft(index: number, offset: number) {
    const target = index + offset;
    if (target < 0 || target >= this.queuedDrafts.length) return;
    const [draft] = this.queuedDrafts.splice(index, 1);
    this.queuedDrafts.splice(target, 0, draft);
    this.saveQueuedDrafts();
  }

  private removeQueuedDraft(index: number) {
    this.queuedDrafts.splice(index, 1);
    this.saveQueuedDrafts();
  }

  private restoreQueuedDraft(index: number) {
    if (this.draft) return;
    const queued = this.queuedDrafts[index];
    if (!queued || queued.receiptId) return;
    this.draft = queued.text;
    this.commandsDismissed = true;
    this.removeQueuedDraft(index);
    this.focusComposer();
  }

  private canReleaseQueuedReceipt(queued: QueuedDraft) {
    if (
      !queued.receiptId ||
      !this.canSubmitText ||
      (this.status !== "idle" && this.status !== "done")
    )
      return false;
    const pending = this.pendingMessages.find(({ receiptId }) => receiptId === queued.receiptId);
    return !pending || pending.state === "unknown";
  }

  private releaseQueuedReceipt(queued: QueuedDraft) {
    if (!this.canReleaseQueuedReceipt(queued)) return;
    const pending = this.pendingMessages.find(({ receiptId }) => receiptId === queued.receiptId);
    if (pending) this.removePending(pending.id);
    if (this.awaitingQueuedCompletion === queued.receiptId) this.awaitingQueuedCompletion = "";
    queued.receiptId = undefined;
    this.sendError = "수신 여부가 확인되지 않았습니다. 대화 기록을 확인한 뒤 다시 보내세요.";
    this.saveQueuedDrafts();
  }

  private renderQueuedDrafts() {
    if (!this.queuedDrafts.length) return null;
    const awaiting = this.awaitingQueuedCompletion;
    const canStopWaiting =
      awaiting &&
      this.status === "done" &&
      this.canSubmitText &&
      !this.queuedDrafts.some(({ receiptId }) => receiptId === awaiting);
    return html`<details class="queued-drafts">
      <summary>보낼 메시지 대기 목록 · ${this.queuedDrafts.length}건</summary>
      ${this.awaitingQueuedCompletion ? html`<small role="status">이전 대기 메시지의 응답 종료 확인 중</small>` : null}
      ${
        canStopWaiting
          ? html`<button
              type="button"
              @click=${() => {
                if (
                  this.awaitingQueuedCompletion !== awaiting ||
                  this.status !== "done" ||
                  !this.canSubmitText
                )
                  return;
                this.awaitingQueuedCompletion = "";
                this.sendError =
                  "이전 응답의 종료 신호를 확인하지 못했습니다. Claude가 대기 중인지 확인한 뒤 보내세요.";
                this.saveQueuedDrafts();
              }}
            >
              종료 확인 중단
            </button>`
          : null
      }
      <small>Claude가 대기 중이면 목록에서 바로 보낼 수 있습니다.</small>
      ${repeat(
        this.queuedDrafts,
        (draft) => draft.id,
        (draft, index) => html`
          <div>
            <textarea
              aria-label=${`대기 메시지 ${index + 1}`}
              .value=${draft.text}
              ?readonly=${!!draft.receiptId}
              @input=${(event: Event) => {
                draft.text = (event.target as HTMLTextAreaElement).value;
                this.saveQueuedDrafts();
              }}
            ></textarea>
            <div class="history-controls">
              <button
                type="button"
                ?disabled=${!!draft.receiptId || !this.canSendQueued(draft.text)}
                @click=${() => this.sendQueued(draft)}
              >
                지금 보내기
              </button>
              <button
                type="button"
                ?disabled=${!!draft.receiptId || !!this.draft || !draft.text.trim()}
                @click=${() => this.restoreQueuedDraft(index)}
              >
                입력창으로
              </button>
              <button
                type="button"
                ?disabled=${index === 0}
                @click=${() => this.moveQueuedDraft(index, -1)}
              >
                위로
              </button>
              <button
                type="button"
                ?disabled=${index === this.queuedDrafts.length - 1}
                @click=${() => this.moveQueuedDraft(index, 1)}
              >
                아래로
              </button>
              <button
                type="button"
                ?disabled=${!!draft.receiptId}
                @click=${() => this.removeQueuedDraft(index)}
              >
                삭제
              </button>
              ${draft.receiptId ? html`<small>수신 확인 대기 · 미확인 상태에서는 다시 보내지 않습니다.</small>` : null}
              ${this.canReleaseQueuedReceipt(draft) ? html`<button type="button" @click=${() => this.releaseQueuedReceipt(draft)}>수신 확인 중단</button>` : null}
            </div>
          </div>
        `,
      )}
    </details>`;
  }

  private get selectedCommand() {
    return slashCommands.find(({ name }) => name === this.draft.trim().toLowerCase());
  }

  private async send() {
    const text = this.draft;
    if (!this.canSend) return;
    const command = this.selectedCommand;
    if (command) {
      await this.runCommand(command);
      return;
    }
    await this.submitText(text);
  }

  private confirmQueued(receiptId: string) {
    const index = this.queuedDrafts.findIndex((queued) => queued.receiptId === receiptId);
    if (index >= 0) this.removeQueuedDraft(index);
  }

  private async sendQueued(queued: QueuedDraft) {
    if (queued.receiptId || !this.canSendQueued(queued.text)) return;
    queued.receiptId = crypto.randomUUID();
    this.awaitingQueuedCompletion = queued.receiptId;
    this.saveQueuedDrafts();
    if (!(await this.submitText(queued.text, queued.receiptId))) {
      this.awaitingQueuedCompletion = "";
      queued.receiptId = undefined;
      this.saveQueuedDrafts();
    }
  }

  private async submitText(text: string, queuedReceipt?: string) {
    this.sending = true;
    this.sendError = "";
    this.failedDraft = "";
    const pending = {
      id: ++this.nextSend,
      receiptId: queuedReceipt ?? crypto.randomUUID(),
      text,
      known: new Set(this.messages.map(({ id }) => id)),
      state: "sending" as const,
    };
    this.pendingMessages.push(pending);
    this.following = true;
    this.unseenMessages = 0;
    if (!queuedReceipt) this.draft = "";
    try {
      await sendMessage(this.sessionId, text, pending.receiptId);
      const entry = this.pendingMessages.find(({ id }) => id === pending.id);
      if (entry?.state === "sending") {
        entry.state = "waiting";
        this.sendTimers.set(
          entry.id,
          setTimeout(() => {
            this.sendTimers.delete(entry.id);
            entry.state = "unknown";
            this.requestUpdate();
          }, 10000),
        );
      }
      return true;
    } catch (err) {
      this.removePending(pending.id);
      if (!queuedReceipt) {
        if (!this.draft) this.draft = text;
        else this.failedDraft = text;
      }
      this.sendError = err instanceof Error ? err.message : String(err);
      return false;
    } finally {
      this.sending = false;
    }
  }

  private async interrupt() {
    if (this.interrupting) return;
    this.interrupting = true;
    this.sendError = "";
    try {
      await interruptSession(this.sessionId);
    } catch {
      this.sendError = "중단 요청을 보내지 못했습니다. 터미널에서 확인하세요.";
    } finally {
      this.interrupting = false;
    }
  }

  private showTerminal() {
    this.dispatchEvent(new CustomEvent("show-terminal", { bubbles: true, composed: true }));
  }

  override render() {
    const matches = this.commandMatches;
    const editsByTurnEnd = turnEdits(this.messages);
    const latest = this.messages.at(-1);
    const contextTokens = this.messages.findLast(
      (message) => message.context_input_tokens,
    )?.context_input_tokens;
    const workingLabel =
      latest?.kind === "tool" && !latest.completed
        ? `${toolLabel(latest.tool_name)} 실행 중`
        : "Claude 작업 중";
    return html`
      <!-- One element in the first grid row so the list stays in the 1fr row. -->
      <div>
        ${
          this.usage
            ? html`<div class="history-controls" aria-label="Claude 사용량">
                ${
                  this.usage.context_window?.used_percentage !== undefined
                    ? html` <small
                        >컨텍스트 ${usagePercent(this.usage.context_window.used_percentage)} · 한도
                        ${this.usage.context_window.context_window_size.toLocaleString()}
                        토큰</small
                      >`
                    : null
                }
                ${renderRateWindow("5시간", this.usage.rate_limits?.five_hour)}
                ${renderRateWindow("7일", this.usage.rate_limits?.seven_day)}
              </div>`
            : null
        }
        ${
          contextTokens
            ? html`<div class="history-controls">
                <small title="Claude가 마지막으로 기록한 요청의 입력 토큰 수. 캐시 입력 포함."
                  >최근 요청 입력 · ${contextTokens.toLocaleString()} 토큰</small
                >
                <button
                  type="button"
                  ?disabled=${!(this.status === "idle" || this.status === "done") || !!this.waitingForms.length || !!this.permissions.length}
                  @click=${() => this.dispatchEvent(new CustomEvent("open-context"))}
                >
                  컨텍스트 상세
                </button>
              </div>`
            : null
        }
        ${
          this.status === "working" || this.status === "blocked"
            ? html`<div class="blocked">
                <span role="status"
                  >${this.status === "working" ? workingLabel : "사용자 응답 대기"}</span
                >
                <button
                  type="button"
                  ?disabled=${this.interrupting || this.deciding}
                  @click=${this.interrupt}
                >
                  응답 중단
                </button>
              </div>`
            : null
        }
        ${
          this.status === "blocked" && !this.permissions.length && !this.waitingForms.length
            ? html`<div class="blocked" role="status">
                <span>터미널에서 확인이 필요합니다</span>
                <button type="button" @click=${this.showTerminal}>터미널로 이동</button>
              </div>`
            : null
        }
        ${
          this.loadError
            ? html`<div class="load">
                <p class="error" role="alert">
                  대화를 불러오지 못했습니다. 앞 메시지가 빠졌을 수 있습니다: ${this.loadError}
                </p>
                <button type="button" @click=${() => this.load()}>대화 다시 불러오기</button>
              </div>`
            : null
        }
      </div>
      <ol @scroll=${this.onTranscriptScroll}>
        ${repeat(
          groupActivity(this.messages),
          (group) => group[0].id,
          (group) => html`
            ${
              group.length === 1
                ? this.renderMessage(group[0], true)
                : html` <li class="activity">
                    <details>
                      <summary>
                        도구 활동
                        ${group.length}건${group.some((message) => message.is_error) ? " · 실패 포함" : ""}
                      </summary>
                      <ul>
                        ${repeat(
                          group,
                          (message) => message.id,
                          (message) => this.renderMessage(message, true),
                        )}
                      </ul>
                    </details>
                  </li>`
            }
            ${this.renderTurnEdits(editsByTurnEnd.get(group[group.length - 1].id))}
          `,
        )}
        ${
          this.messages.some(({ tool_name }) => isSubagentTool(tool_name))
            ? html` <li>
                <details
                  @toggle=${(event: Event) => {
                    this.subagentPanelOpen = (event.currentTarget as HTMLDetailsElement).open;
                    if (this.subagentPanelOpen) void this.loadSubagent(this.selectedSubagent);
                    else this.stopSubagentRefresh();
                  }}
                >
                  <summary>하위 에이전트 대화</summary>
                  <div class="history-controls">
                    <select
                      aria-label="하위 에이전트"
                      @change=${(event: Event) => this.loadSubagent((event.target as HTMLSelectElement).value)}
                    >
                      <option value="">대화 선택</option>
                      ${this.subagentIDs.map((id) => html`<option value=${id} ?selected=${id === this.selectedSubagent}>${id}</option>`)}
                    </select>
                    <button type="button" @click=${() => this.loadSubagent(this.selectedSubagent)}>
                      기록 새로고침
                    </button>
                    ${this.subagentStatus ? html`<small role="status">${this.subagentStatus}</small>` : null}
                  </div>
                  <ul aria-label="하위 에이전트 메시지">
                    ${this.subagentMessages.map((message) => this.renderMessage(message))}
                  </ul>
                </details>
              </li>`
            : null
        }
        ${this.pendingMessages.map(
          (pending) =>
            html`<li class="user">
              ${pending.text}<small role="status"
                >${pending.state === "received" ? "Claude 수신 확인" : pending.state === "sending" ? "전송 중" : pending.state === "waiting" ? "수신 확인 중" : "수신 여부 미확인"}</small
              >
            </li>`,
        )}
      </ol>
      <form @submit=${this.onSubmit}>
        <div class="history-controls">
          <button
            type="button"
            aria-pressed=${this.searching}
            @click=${() => {
              this.searching = !this.searching;
              this.requestUpdate();
              if (this.searching)
                void this.updateComplete.then(() =>
                  this.renderRoot.querySelector<HTMLInputElement>("input[type=search]")?.focus(),
                );
            }}
          >
            대화 검색
          </button>
          ${
            !this.following
              ? html`<button type="button" @click=${this.followLatest}>
                  최신 메시지${this.unseenMessages ? ` · 새 메시지 ${this.unseenMessages}개` : ""}
                </button>`
              : null
          }
          ${
            this.searching
              ? html`
                  <input
                    type="search"
                    aria-label="대화 검색어"
                    .value=${this.search}
                    @keydown=${(event: KeyboardEvent) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        this.findMessage(event.shiftKey ? -1 : 1);
                      }
                    }}
                    @input=${(event: Event) => {
                      this.search = (event.target as HTMLInputElement).value;
                      this.searchIndex = 0;
                      this.findMessage(0);
                      this.requestUpdate();
                    }}
                  />
                  <button
                    type="button"
                    ?disabled=${!this.searchResults.length}
                    @click=${() => this.findMessage(-1)}
                  >
                    이전 결과
                  </button>
                  <button
                    type="button"
                    ?disabled=${!this.searchResults.length}
                    @click=${() => this.findMessage(1)}
                  >
                    다음 결과
                  </button>
                  <small role="status"
                    >${this.searchResults.length ? `${this.searchIndex + 1} / ${this.searchResults.length}` : "결과 없음"}</small
                  >
                `
              : null
          }
        </div>
        ${repeat(
          this.waitingForms,
          ({ id }) => id,
          ({ id, title }) => html`
            <div class="permission">
              <span>입력 요청 · ${title}</span>
              <button
                type="button"
                @click=${() => this.dispatchEvent(new CustomEvent("show-form", { detail: id }))}
              >
                폼으로 이동
              </button>
            </div>
          `,
        )}
        ${repeat(
          this.permissions,
          (request) => request.id,
          (request) =>
            request.questions?.length
              ? this.renderQuestion(request)
              : html`
                  <section class="permission" aria-label=${`${request.tool ?? "Bash"} 실행 권한`}>
                    <strong>${request.tool ?? "Bash"} 실행 권한</strong>
                    <pre>${request.command}</pre>
                    <button
                      type="button"
                      ?disabled=${this.deciding}
                      @click=${() => this.decide(request.id, "allow")}
                    >
                      이번만 허용
                    </button>
                    <button
                      type="button"
                      ?disabled=${this.deciding}
                      @click=${() => this.decide(request.id, "deny")}
                    >
                      거절
                    </button>
                    <button type="button" ?disabled=${this.deciding} @click=${this.showTerminal}>
                      터미널에서 확인
                    </button>
                  </section>
                `,
        )}
        ${this.permissionFeedback ? html`<p class="load" role="status">${this.permissionFeedback}</p>` : null}
        ${
          matches.length
            ? html`<div id="slash-commands" class="commands" role="listbox" aria-label="명령어">
                ${matches.map(
                  (command, i) =>
                    html`${
                        i === 0 || completionGroup(command) !== completionGroup(matches[i - 1])
                          ? html`<small role="presentation">${completionGroup(command)}</small>`
                          : null
                      }<button
                        id=${`slash-option-${i}`}
                        type="button"
                        role="option"
                        aria-selected=${i === this.commandIndex ? "true" : "false"}
                        aria-disabled=${this.commandUnavailable(command) ? "true" : "false"}
                        @click=${() => this.runCommand(command)}
                      >
                        <span><strong>${command.label}</strong> <code>${command.name}</code></span>
                        <small>${this.commandUnavailable(command) || command.description}</small>
                      </button>`,
                )}
              </div>`
            : null
        }
        <slot name="composer-panel"></slot>
        ${this.completionError && !this.commandsDismissed ? html`<small role="status">${this.completionError}</small>` : null}
        <div class="composer">
          <textarea
            aria-label="메시지"
            aria-controls=${matches.length ? "slash-commands" : ""}
            aria-activedescendant=${matches.length ? `slash-option-${this.commandIndex}` : ""}
            placeholder="메시지를 입력하세요"
            .value=${this.draft}
            @input=${this.onInput}
            @keydown=${this.onKeydown}
          ></textarea>
          <div class="composer-actions">
            <button
              type="button"
              aria-expanded=${matches.length ? "true" : "false"}
              @click=${this.toggleCommands}
            >
              명령어
            </button>
            <button
              type="button"
              ?disabled=${this.status === "exited"}
              @click=${this.openFileSearch}
            >
              파일 선택
            </button>
            <div class="composer-send">
              ${
                this.status === "working"
                  ? html`<button
                      type="button"
                      ?disabled=${!isQueueableText(this.draft)}
                      @click=${this.queueDraft}
                    >
                      대기 목록에 추가
                    </button>`
                  : null
              }
              <slot name="composer-model"></slot>
              <button type="submit" ?disabled=${!this.canSend}>보내기</button>
            </div>
          </div>
        </div>
        ${this.renderQueuedDrafts()}
        ${this.sendError ? html`<span class="error" role="alert">${this.sendError}</span>` : null}
        ${
          this.failedDraft
            ? html`<button
                type="button"
                @click=${() => {
                  this.draft = this.failedDraft + (this.draft ? "\n" + this.draft : "");
                  this.failedDraft = "";
                }}
              >
                보내지 못한 메시지 복구
              </button>`
            : null
        }
      </form>
    `;
  }

  private renderQuestion(request: PermissionRequest) {
    return html`<section class="permission" aria-label="Claude 질문">
      ${request.questions?.map(
        (question, i) =>
          html` <fieldset data-question=${i} ?disabled=${this.deciding}>
            <legend>${question.question}</legend>
            ${(question.options ?? []).map(
              (option) =>
                html`<label>
                  <input
                    type=${question.multiple ? "checkbox" : "radio"}
                    name=${`${request.id}-${i}`}
                    value=${option.label}
                  />
                  ${option.label} ${option.description}
                </label>`,
            )}
          </fieldset>`,
      )}
      <button
        type="button"
        ?disabled=${this.deciding}
        @click=${(event: MouseEvent) => {
          const card = (event.currentTarget as HTMLElement).closest("section");
          if (!card || !request.questions) return;
          const answers = request.questions.map(
            (q, i) =>
              [
                q.question,
                [
                  ...card.querySelectorAll<HTMLInputElement>(
                    `[data-question="${i}"] input:checked`,
                  ),
                ].map((input) => input.value),
              ] as const,
          );
          if (answers.some(([, choices]) => !choices.length)) {
            this.permissionFeedback = "모든 질문에 답변을 선택해 주세요.";
            return;
          }
          void this.decide(request.id, Object.fromEntries(answers));
        }}
      >
        답변 보내기
      </button>
      <button type="button" ?disabled=${this.deciding} @click=${this.showTerminal}>
        터미널에서 답변
      </button>
    </section>`;
  }

  private stopSubagentRefresh() {
    this.subagentRequest++;
    clearTimeout(this.subagentTimer);
    this.subagentTimer = undefined;
  }

  private scheduleSubagentRefresh() {
    if (
      !this.subagentPolling ||
      !this.subagentPanelOpen ||
      !this.selectedSubagent ||
      !this.isConnected ||
      this.subagentTimer !== undefined
    )
      return;
    this.subagentTimer = setTimeout(() => {
      this.subagentTimer = undefined;
      void this.loadSubagent(this.selectedSubagent, true);
    }, 1500);
  }

  private async loadSubagent(id = "", refresh = false) {
    this.stopSubagentRefresh();
    const request = ++this.subagentRequest;
    this.selectedSubagent = id;
    if (!refresh) {
      this.subagentMessages = [];
      this.subagentStatus = "하위 에이전트 대화 불러오는 중";
      this.requestUpdate();
    }
    try {
      if (id) {
        const messages = await listSubagentMessages(this.sessionId, id);
        if (request !== this.subagentRequest) return;
        this.subagentMessages = messages;
        this.subagentStatus = messages.length ? "" : "표시할 메시지가 없습니다.";
      } else {
        const ids = await listSubagents(this.sessionId);
        if (request !== this.subagentRequest) return;
        this.subagentIDs = ids;
        this.subagentStatus = ids.length ? "" : "저장된 하위 에이전트 대화가 없습니다.";
      }
    } catch {
      if (request !== this.subagentRequest) return;
      this.subagentStatus = "하위 에이전트 대화를 불러오지 못했습니다.";
    }
    this.requestUpdate();
    this.scheduleSubagentRefresh();
  }

  private renderTurnEdits(edits?: EditPreview[]) {
    if (!edits?.length) return null;
    return html`<li class="turn-edits">
      <details>
        <summary>파일 변경 ${edits.length}건</summary>
        ${edits.map(
          (edit) =>
            html` <details>
              <summary>${edit.file}</summary>
              ${renderEditText(edit)}
            </details>`,
        )}
      </details>
    </li>`;
  }

  private renderMessage(m: ChatMessage, mainConversation = false) {
    if (m.kind === "compact") return html`<li data-message class="activity">대화 요약 완료</li>`;
    if (m.kind === "tool") {
      // One line: the list keeps white-space, so no template whitespace inside.
      const cls = m.is_error ? "tool failed" : "tool";
      const subagent = isSubagentTool(m.tool_name);
      const line =
        toolLabel(m.tool_name) +
        (m.is_error ? " (실패)" : subagent && !m.completed ? " 실행 중" : "");
      const outcome = `${subagent ? "하위 에이전트" : "도구"} 실행 ${m.is_error ? "실패" : "완료"}`;
      if (m.completed) {
        return html`<li data-message class=${cls}>
          <details>
            <summary>${line}</summary>
            <div>${outcome}</div>
            ${
              m.changed_paths?.length
                ? html`<div>
                    실행 중 관측된 파일 변경
                    <ul>
                      ${m.changed_paths.map((path) => html`<li>${path}</li>`)}
                    </ul>
                  </div>`
                : null
            }
            ${m.input_fields?.length ? html`<div>입력 항목 · ${m.input_fields.join(", ")}</div>` : null}
            ${m.result_bytes ? html`<div>결과 크기 · ${m.result_bytes.toLocaleString()}바이트</div>` : null}
            ${
              m.edit
                ? html`<div class="code-block">
                    <strong>${m.edit.file}</strong>
                    ${renderEditText(m.edit)}
                  </div>`
                : null
            }
          </details>
        </li>`;
      }
      return html`<li data-message class=${cls}>${line}</li>`;
    }
    const body = m.role === "assistant" ? this.renderAnswer(m.text) : m.text;
    return html`<li data-message data-chat-id=${m.id} class=${m.role}>
      <div class="message-text">${body}</div>
      ${m.role === "assistant" ? this.renderAnswerActions(m, mainConversation) : null}
    </li>`;
  }

  private renderAnswerActions(m: ChatMessage, mainConversation: boolean) {
    const canFork =
      mainConversation &&
      this.canFork &&
      (this.status === "idle" || this.status === "done" || this.status === "exited") &&
      !this.waitingForms.length;
    const copied = this.copiedAnswer?.id === m.id ? this.copiedAnswer : undefined;
    const copyLabel = copied ? (copied.ok ? "복사됨" : "복사 실패") : "답변 복사";
    return html`<div class="answer-actions">
      <button
        type="button"
        class="icon"
        aria-label=${copyLabel}
        title=${copyLabel}
        @click=${() => this.copyAnswer(m)}
      >
        ${copied?.ok ? checkIcon(16) : copyIcon(16)}
      </button>
      ${
        canFork
          ? html`<button
              type="button"
              class="icon"
              aria-label="이 답변까지 새 탭에서 열기"
              title="이 답변까지 새 탭에서 열기"
              @click=${() => this.dispatchEvent(new CustomEvent("fork-session", { detail: m.id }))}
            >
              ${newTabIcon(16)}
            </button>`
          : null
      }
    </div>`;
  }

  private async copyAnswer(m: ChatMessage) {
    let ok = true;
    try {
      await navigator.clipboard.writeText(m.text);
    } catch {
      ok = false;
    }
    this.copiedAnswer = { id: m.id, ok };
  }

  private renderAnswer(text: string) {
    const blocks = text.split(/```([\w+-]*)\r?\n([\s\S]*?)(?:\r?\n)?```/u);
    return blocks.map((block, index) => {
      if (index % 3 === 0) return renderInlineText(block);
      if (index % 3 === 1) return null;
      return html`<div class="code-block">
        <div class="code-actions">
          ${blocks[index - 1] ? html`<small>${blocks[index - 1]}</small>` : null}
          <button
            type="button"
            @click=${async (event: Event) => {
              const button = event.currentTarget as HTMLButtonElement;
              try {
                await navigator.clipboard.writeText(block);
                button.textContent = "복사됨";
              } catch {
                button.textContent = "복사 실패";
              }
            }}
          >
            코드 복사
          </button>
          <button
            type="button"
            aria-pressed="false"
            @click=${(event: Event) => {
              const button = event.currentTarget as HTMLButtonElement;
              const wrapped =
                button.closest(".code-block")?.querySelector("pre")?.classList.toggle("wrapped") ??
                false;
              button.setAttribute("aria-pressed", String(wrapped));
            }}
          >
            줄바꿈
          </button>
        </div>
        <pre><code>${highlightCode(blocks[index - 1], block)}</code></pre>
      </div>`;
    });
  }
}

function usagePercent(value: number) {
  return value.toLocaleString(undefined, { maximumFractionDigits: 1 }) + "%";
}

function renderRateWindow(label: string, window?: { used_percentage: number; resets_at?: number }) {
  if (!window) return null;
  const reset = window.resets_at ? new Date(window.resets_at * 1000) : null;
  return html`<small title=${reset ? `초기화 · ${reset.toLocaleString()}` : ""}
    >${label} 사용량 ${usagePercent(window.used_percentage)}</small
  >`;
}

function isQueueableText(text: string) {
  const input = stripTerminalControls(text).trim();
  return !!input && !/^[!/]/u.test(input);
}

function comparableText(text: string) {
  return stripTerminalControls(text).replace(/\r\n?/gu, "\n").trim();
}

function stripTerminalControls(text: string) {
  return text.replace(/\p{Cc}/gu, (char) => (/[\t\r\n]/u.test(char) ? char : ""));
}

function renderInlineText(text: string) {
  return text
    .split(/(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*|!\[[^\]\n]*\]\([^\s)]+\))/u)
    .map((part) => {
      const image = /^!\[([^\]\n]*)\]\(([^\s)]+)\)$/u.exec(part);
      if (image) return keyed(part, renderChatImage(part, image[1], image[2]));
      if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
        return html`<code>${part.slice(1, -1)}</code>`;
      }
      if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
        return html`<strong>${part.slice(2, -2)}</strong>`;
      }
      return part;
    });
}

function renderChatImage(original: string, alt: string, source: string) {
  const url = URL.parse(source);
  if (!url || url.protocol !== "https:" || url.username || url.password) return original;
  return html`<span class="image-preview">
    <button
      type="button"
      aria-expanded="false"
      @click=${(event: Event) => {
        const button = event.currentTarget as HTMLButtonElement;
        const preview = button.nextElementSibling;
        if (!preview) return;
        if (preview.hasChildNodes()) {
          preview.replaceChildren();
          button.setAttribute("aria-expanded", "false");
          return;
        }
        const image = document.createElement("img");
        image.alt = alt;
        image.referrerPolicy = "no-referrer";
        image.crossOrigin = "anonymous";
        image.addEventListener(
          "error",
          () => {
            if (preview.contains(image))
              image.replaceWith(document.createTextNode("이미지를 불러올 수 없습니다."));
          },
          { once: true },
        );
        image.src = url.href;
        preview.append(image);
        button.setAttribute("aria-expanded", "true");
      }}
    >
      이미지 미리보기 · ${alt || "이미지"} (${url.hostname})</button
    ><span role="status"></span>
  </span>`;
}

type EditPreview = NonNullable<ChatMessage["edit"]>;

function renderEditText(edit: EditPreview) {
  const changes = diffLines(edit.before, edit.after, { maxEditLength: 512 });
  if (changes) {
    return html`<div class="edit-diff" aria-label="줄 단위 변경 내역">
      ${changes.map((change) => {
        const kind = change.added ? "added" : change.removed ? "removed" : "context";
        const marker = change.added ? "+" : change.removed ? "-" : " ";
        return change.value
          .replace(/\r?\n$/u, "")
          .split(/\r?\n/u)
          .map((line) => html`<code class=${`diff-${kind}`}>${marker}${line}</code>`);
      })}
    </div>`;
  }
  return html`<div>변경 전</div>
    <pre><code>${edit.before}</code></pre>
    <div>변경 후</div>
    <pre><code>${edit.after}</code></pre>`;
}

function turnEdits(messages: ChatMessage[]) {
  const byEnd = new Map<string, EditPreview[]>();
  let last: string | undefined;
  let edits: EditPreview[] = [];
  for (const message of messages) {
    if (message.role === "user" && message.kind === "text") {
      if (last && edits.length) byEnd.set(last, edits);
      edits = [];
    }
    if (message.completed && !message.is_error && message.edit) edits.push(message.edit);
    last = message.id;
  }
  if (last && edits.length) byEnd.set(last, edits);
  return byEnd;
}

function groupActivity(messages: ChatMessage[]): ChatMessage[][] {
  const groups: ChatMessage[][] = [];
  for (const message of messages) {
    const previous = groups.at(-1);
    if (
      message.kind === "tool" &&
      message.completed &&
      previous?.[0].kind === "tool" &&
      previous[0].completed
    ) {
      previous.push(message);
    } else {
      groups.push([message]);
    }
  }
  return groups;
}

/** Metamong's own tools, named by what they do (docs/frontend.md §1). */
const ownTools = new Map([
  ["mcp__metamong__render_ui", "화면 그리기"],
  ["mcp__metamong__request_input", "입력 요청"],
]);

/** The name a tool message shows: a meaning for Metamong tools, the bare tool for other MCP tools. */
function toolLabel(name: string): string {
  if (isSubagentTool(name)) return "하위 에이전트";
  const own = ownTools.get(name);
  if (own) return own;
  const mcp = /^mcp__.+?__(.+)$/.exec(name);
  return mcp?.[1] ?? name;
}

function isSubagentTool(name: string) {
  return name === "Agent" || name === "Task";
}

customElements.define("metamong-chat", MetamongChat);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-chat": MetamongChat;
  }
}
