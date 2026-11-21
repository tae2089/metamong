import { LitElement, css, html, nothing, type PropertyValues, type SVGTemplateResult } from "lit";
import { onFirstLine, onLastLine } from "./caret-line";
import { diffLines } from "diff";
import { repeat } from "lit/directives/repeat.js";
import { keyed } from "lit/directives/keyed.js";
import { styleMap } from "lit/directives/style-map.js";
import { highlightCode } from "./chat-code";
import {
  arrowUpIcon,
  checkIcon,
  chevronIcon,
  copyIcon,
  fileIcon,
  globeIcon,
  newTabIcon,
  pencilIcon,
  plugIcon,
  plusIcon,
  queueIcon,
  rewindIcon,
  screenIcon,
  searchIcon,
  shieldIcon,
  slashIcon,
  sparkleIcon,
  steerIcon,
  stopIcon,
  terminalIcon,
  trashIcon,
  wrapIcon,
  wrenchIcon,
} from "./icons";
import { controls } from "./styles";
import {
  chatWidths,
  defaultDisplay,
  displayChangeEvent,
  fontSizes,
  loadDisplay,
  parseDisplay,
  type ChatDisplay,
} from "./chat-display";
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
  openURL,
  resolvePermission,
  saveAttachment,
  sendMessage,
  type ChatBatch,
  type ChatMessage,
  type PermissionRequest,
  type SessionStatus,
  type SessionUsage,
} from "./wails";
import { msg, str } from "@lit/localize";
import { errorText } from "./errors";
import { findTextRanges } from "./text-find";
import "./metamong-find-bar";
import "./metamong-usage-ring";
import { renderRateDetail } from "./usage";

const slashCommands = [
  {
    name: "/model",
    get label() {
      return msg("Change model");
    },
    get description() {
      return msg("Choose the Claude model for this conversation");
    },
    event: "open-model",
  },
  {
    name: "/mcp",
    get label() {
      return msg("MCP connection status");
    },
    get description() {
      return msg("Check the server list and connection status");
    },
    event: "open-mcp",
  },
  {
    name: "/effort",
    get label() {
      return msg("Reasoning effort");
    },
    get description() {
      return msg("Choose Claude's reasoning effort");
    },
    event: "open-model",
  },
  {
    name: "/permissions",
    get label() {
      return msg("Permission mode");
    },
    get description() {
      return msg("Choose this session's permission mode");
    },
    event: "plan",
  },
  {
    name: "/stop",
    get label() {
      return msg("Stop response");
    },
    get description() {
      return msg("Stop the current Claude task");
    },
    event: "stop",
  },
  {
    name: "/compact",
    get label() {
      return msg("Summarize conversation");
    },
    get description() {
      return msg("Compact the current conversation's context");
    },
    event: "compact",
  },
  {
    name: "/clear",
    get label() {
      return msg("Clear conversation");
    },
    get description() {
      return msg("Start a new conversation in this tab");
    },
    event: "clear",
  },
  {
    name: "/rewind",
    get label() {
      return msg("Rewind conversation");
    },
    get description() {
      return msg("Open the conversation before an earlier message in a new tab");
    },
    event: "open-rewind",
  },
  {
    name: "/context",
    get label() {
      return msg("Context usage");
    },
    get description() {
      return msg("Check Claude's usage for this conversation");
    },
    event: "open-context",
  },
  {
    name: "/usage",
    get label() {
      return msg("Account usage");
    },
    get description() {
      return msg("Check the Claude account's usage and limits");
    },
    event: "open-usage",
  },
  {
    name: "/fast",
    get label() {
      return msg("Fast mode");
    },
    get description() {
      return msg("Choose fast mode for this session");
    },
    event: "open-fast",
  },
  {
    name: "/plan",
    get label() {
      return msg("Plan mode");
    },
    get description() {
      return msg("Choose Claude's plan mode");
    },
    event: "plan",
  },
  {
    name: "/resume",
    get label() {
      return msg("Earlier conversations");
    },
    get description() {
      return msg("Choose a saved session");
    },
    event: "resume-session",
  },
  {
    name: "/fork",
    get label() {
      return msg("Fork conversation");
    },
    get description() {
      return msg("Continue this conversation in a new session");
    },
    event: "fork-session",
  },
  {
    name: "/new",
    get label() {
      return msg("New conversation");
    },
    get description() {
      return msg("Keep this conversation and open a new session");
    },
    event: "new-session",
  },
  {
    name: "/terminal",
    get label() {
      return msg("Open terminal");
    },
    get description() {
      return msg("View the Claude terminal for the same session");
    },
    event: "show-terminal",
  },
  {
    name: "/canvas",
    get label() {
      return msg("Toggle canvas view");
    },
    get description() {
      return msg("Switch between the wide chat view and the view with the canvas");
    },
    event: "toggle-canvas",
  },
] as const;

type AppCommand = (typeof slashCommands)[number];
type QueuedDraft = { id: number; text: string; receiptId?: string };

/** A file saved for the message, or a long paste kept out of the input box (spec §4.6). */
type Attachment =
  | { id: number; kind: "file"; name: string; path: string }
  | { id: number; kind: "paste"; text: string; lines: number };

/** Pastes longer than either limit become a chip instead of input text. */
const longPasteChars = 2000;
const longPasteLines = 40;
const maxAttachmentBytes = 20 << 20;
const maxDenyReasonBytes = 500;
/**
 * Detail of the continue-interrupted and reopen events. The reopen's owner
 * calls settled with whether the session was reopened.
 */
export interface ReopenRequest {
  settled(ok: boolean): void;
}

type PermissionDecision = "allow" | "allow_session" | "deny";
/** One permission decision shown in the transcript (spec §4.6). */
type DecisionRecord = { id: string; afterId: string; text: string; reason: string };
type Completion =
  | AppCommand
  | {
      name: string;
      label: string;
      description: string;
      kind: "command" | "skill" | "file";
    };

function completionGroup(entry: Completion) {
  if (!("kind" in entry)) return msg("Metamong command");
  switch (entry.kind) {
    case "skill":
      return msg("Skill");
    case "command":
      return msg("Claude command");
    case "file":
      return msg("File");
  }
}

// Numbers each chat so its search highlights have their own names.
let findBars = 0;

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
    interrupted: { type: Boolean },
    reopening: { state: true },
    messages: { state: true },
    draft: { state: true },
    attachments: { state: true },
    savingAttachments: { state: true },
    sendError: { state: true },
    sending: { state: true },
    loadError: { state: true },
    permissions: { state: true },
    permissionFeedback: { state: true },
    decisionRecords: { state: true },
    deciding: { state: true },
    waitingForms: { attribute: false },
    commandIndex: { state: true },
    commandsDismissed: { state: true },
    commandsOpen: { state: true },
    interrupting: { state: true },
    copiedAnswer: { state: true },
    openPanel: { state: true },
    display: { state: true },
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
  /** The app quit while Claude was replying in this session (spec §4.8). */
  declare interrupted: boolean;
  /** The person asked to continue the cut-off reply once Claude is ready. */
  declare reopening: boolean;
  declare messages: ChatMessage[];
  declare draft: string;
  declare attachments: Attachment[];
  /** How many attachFiles calls are still saving files. */
  declare savingAttachments: number;
  declare sendError: string;
  declare sending: boolean;
  /** Why the current conversation could not be loaded; empty otherwise. */
  declare loadError: string;
  declare permissions: PermissionRequest[];
  declare permissionFeedback: string;
  declare decisionRecords: DecisionRecord[];
  declare deciding: boolean;
  declare waitingForms: WaitingForm[];
  declare commandIndex: number;
  declare commandsDismissed: boolean;
  declare commandsOpen: boolean;
  declare interrupting: boolean;
  /** The answer just copied and whether the copy worked; undefined otherwise. */
  declare copiedAnswer?: { id: string; ok: boolean };
  /** The in-chat panel a slash command opened: /rewind or /usage. */
  declare openPanel: "" | "rewind" | "usage";
  /** The messages /rewind offers, newest first (spec §4.6). */
  private rewindList: ReturnType<typeof rewindChoices> = [];
  /** The answer each user message rewinds to, by message ID (spec §4.6). */
  private rewindTargets = new Map<string, string>();
  /** Long user messages the user unfolded, by message ID (spec §4.6). */
  private unfolded = new Set<string>();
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
  /** Text size and chat width, shared by every open chat. */
  declare display: ChatDisplay;
  private following = true;
  private unseenMessages = 0;
  /** The first message that arrived while I read earlier history; a line marks it. */
  private newMarkId?: string;
  /** Whether newMarkId belongs to the current stretch of reading earlier history. */
  private marking = false;
  /** The answers whose folded work I opened. */
  private openTurns = new Set<string>();
  private searchOpen = false;
  private subagentIDs: string[] = [];
  private selectedSubagent = "";
  private subagentMessages: ChatMessage[] = [];
  private subagentStatus = "";
  private subagentRequest = 0;
  private subagentTimer?: ReturnType<typeof setTimeout>;
  /** When the current turn started working, or 0 between turns. */
  private workingSince = 0;
  private workingTick?: ReturnType<typeof setInterval>;
  private subagentPanelOpen = false;
  private search = "";
  private searchIndex = 0;
  private searchRanges: Range[] = [];
  private readonly searchName = `mm-find-${++findBars}`;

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
    if (changed.has("status")) this.trackWorkingTime();
    const statusBefore = changed.get("status") as SessionStatus | undefined;
    if (statusBefore && statusBefore !== "exited" && this.status === "exited") {
      this.reopening = false;
    }
    if (changed.get("sessionId") !== undefined) this.decisionRecords = [];
    if (changed.has("messages")) {
      this.rewindList = rewindChoices(this.messages);
      this.rewindTargets = new Map(
        this.rewindList.map((choice) => [choice.message.id, choice.answerId]),
      );
    }
    if (
      this.awaitingQueuedCompletion &&
      this.awaitingQueuedCompletion === this.completedPromptId &&
      this.completedPromptFailed
    ) {
      this.sendError = msg(
        "Claude's response to the earlier queued message failed. You can send the remaining messages yourself.",
      );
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
        this.sendError = msg(
          "Claude exited before confirming it received the queued message. Check the conversation, then send it again.",
        );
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
    if (this.searchOpen) this.refreshSearch();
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
      li.working {
        display: flex;
        align-items: center;
        gap: 8px;
        color: var(--mm-muted);
        font-size: 0.9em;
      }
      .spinner {
        flex: none;
        box-sizing: border-box;
        width: 12px;
        height: 12px;
        border: 2px solid var(--mm-border-strong);
        border-top-color: var(--mm-accent);
        border-radius: 50%;
        animation: spin 0.9s linear infinite;
      }
      @keyframes spin {
        to {
          transform: rotate(360deg);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .spinner {
          animation: none;
        }
      }
      .transcript {
        position: relative;
        display: grid;
        min-height: 0;
      }
      metamong-find-bar {
        position: absolute;
        top: 8px;
        right: 16px;
        z-index: 2;
      }
      ol {
        list-style: none;
        min-height: 0;
        margin: 0;
        padding: 24px clamp(12px, 3.5%, 28px);
        /* Room for the jump rail on the right edge. */
        padding-inline-end: max(clamp(12px, 3.5%, 28px), 30px);
        overflow-y: auto;
        display: grid;
        gap: 14px;
        align-content: start;
      }
      /* The list and the composer share one centered column. */
      ol,
      form {
        grid-template-columns: minmax(0, var(--chat-width, 72ch));
        justify-content: center;
      }
      li {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        padding: 8px 12px;
        border-radius: var(--mm-radius);
        max-width: 100%;
        box-sizing: border-box;
        line-height: 1.6;
      }
      /* Marks for my messages; overflow stays visible so the hover label shows. */
      .jump-rail {
        position: absolute;
        top: 50%;
        right: 4px;
        z-index: 1;
        display: flex;
        flex-direction: column;
        max-height: 70%;
        transform: translateY(-50%);
      }
      .jump-rail button {
        position: relative;
        flex: 0 1 10px;
        min-height: 3px;
        width: 22px;
        padding: 0 4px;
        border: 0;
        background: transparent;
        cursor: pointer;
      }
      .jump-rail button::before {
        content: "";
        display: block;
        width: 8px;
        height: 2px;
        margin-inline-start: auto;
        border-radius: 1px;
        background: var(--mm-border-strong);
        transition: width 120ms;
      }
      .jump-rail button:hover::before,
      .jump-rail button:focus::before {
        width: 14px;
        background: var(--mm-text);
      }
      .jump-rail span {
        display: none;
        position: absolute;
        top: 50%;
        right: calc(100% + 4px);
        max-width: 280px;
        overflow: hidden;
        padding: 4px 8px;
        transform: translateY(-50%);
        border: 1px solid var(--mm-border-strong);
        border-radius: 6px;
        background: var(--mm-raised);
        color: var(--mm-text);
        font-size: 12px;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
      .jump-rail button:hover span,
      .jump-rail button:focus span {
        display: block;
      }
      .history-controls {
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
      .message-text.folded {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        /* Six lines, spec §4.6. */
        -webkit-line-clamp: 6;
        line-clamp: 6;
        overflow: hidden;
      }
      button.fold {
        background: none;
        border: 0;
        color: var(--mm-accent);
        cursor: pointer;
        font: inherit;
        padding: 2px 0;
      }
      /* Time and actions appear when the pointer or focus is on the message, or after a copy. */
      .message-actions {
        align-items: center;
        display: flex;
        gap: 2px;
        margin-top: 4px;
        opacity: 0;
        transition: opacity 0.15s;
      }
      li:hover > .message-actions,
      li:focus-within > .message-actions,
      .message-actions.shown {
        opacity: 1;
      }
      .message-actions time {
        color: var(--mm-muted);
        font-size: 11px;
        margin-right: 4px;
      }
      .queued-drafts {
        background: var(--mm-surface);
        border: 1px solid var(--mm-border);
        border-radius: var(--mm-radius);
        margin: 0 0 6px;
        max-height: 28vh;
        overflow: auto;
      }
      .queued-drafts > summary {
        align-items: center;
        color: var(--mm-muted);
        cursor: pointer;
        display: flex;
        font-size: 12px;
        gap: 6px;
        list-style: none;
        padding: 6px 10px;
      }
      .queued-drafts > summary::-webkit-details-marker {
        display: none;
      }
      .queued-drafts > summary .chevron {
        display: inline-flex;
        margin-left: auto;
        transform: rotate(-90deg);
        transition: transform 0.15s;
      }
      .queued-drafts[open] > summary .chevron {
        transform: none;
      }
      .queued-drafts > summary .queue-icon {
        display: inline-flex;
      }
      .queued-drafts > small {
        color: var(--mm-muted);
        display: block;
        padding: 0 10px 4px;
      }
      .queued-item {
        align-items: center;
        border-top: 1px solid var(--mm-border);
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        padding: 4px 6px 4px 10px;
      }
      .queued-item textarea {
        background: transparent;
        border: none;
        box-sizing: border-box;
        color: var(--mm-text);
        flex: 1 1 0;
        font: inherit;
        min-width: 0;
        resize: none;
      }
      .queued-item > small {
        color: var(--mm-muted);
        flex-basis: 100%;
      }
      .queued-actions {
        display: flex;
        flex: none;
        gap: 2px;
      }
      .queued-actions button {
        align-items: center;
        background: transparent;
        border: none;
        border-radius: 4px;
        color: var(--mm-muted);
        cursor: pointer;
        display: inline-flex;
        height: 24px;
        justify-content: center;
        padding: 0;
        width: 24px;
      }
      .queued-actions button:hover:not(:disabled) {
        background: var(--mm-raised);
        color: var(--mm-text);
      }
      .queued-actions button:disabled {
        cursor: default;
        opacity: 0.4;
      }
      li.user > small {
        display: block;
        opacity: 0.8;
      }
      .code-block {
        background: var(--mm-surface);
        border: 1px solid var(--mm-border);
        border-radius: var(--mm-radius);
        margin: 8px 0;
        min-width: 0;
        overflow: hidden;
      }
      .code-header {
        align-items: center;
        background: var(--mm-raised);
        border-bottom: 1px solid var(--mm-border);
        display: flex;
        gap: 2px;
        padding: 2px 4px 2px 10px;
      }
      .code-block > strong {
        background: var(--mm-raised);
        border-bottom: 1px solid var(--mm-border);
        display: block;
        font-size: 12px;
        padding: 4px 10px;
      }
      .code-header small {
        color: var(--mm-muted);
        font-family: ui-monospace, monospace;
        margin-right: auto;
      }
      .code-header button {
        align-items: center;
        background: transparent;
        border: none;
        border-radius: 4px;
        color: var(--mm-muted);
        cursor: pointer;
        display: inline-flex;
        height: 24px;
        justify-content: center;
        padding: 0;
        width: 24px;
      }
      .code-header button:hover,
      .code-header button[aria-pressed="true"] {
        background: var(--mm-surface);
        color: var(--mm-text);
      }
      .code-header button span {
        display: inline-flex;
      }
      .code-header button .when-copied,
      .code-header button.copied .when-idle {
        display: none;
      }
      .code-header button.copied .when-copied {
        display: inline-flex;
      }
      .code-block pre {
        overflow: auto;
        white-space: pre;
        margin: 0;
        padding: 8px 10px;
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
      /* The question is a bordered bubble; its time, actions and receipt sit below it. */
      li.user {
        display: grid;
        justify-items: end;
        justify-self: end;
        max-width: 80%;
        padding: 0;
      }
      li.user > .bubble {
        padding: 8px 12px;
        background: var(--mm-raised);
        border: 1px solid var(--mm-border);
        border-radius: 12px;
      }
      li.assistant {
        justify-self: start;
        padding: 2px 0;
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
      li.tool,
      li.tool summary {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      li.tool:has(details) {
        display: block;
      }
      li.tool summary,
      li.activity summary {
        cursor: pointer;
        list-style: none;
        border-radius: 4px;
        padding: 1px 4px;
        margin: 0 -4px;
      }
      li.tool summary::-webkit-details-marker,
      li.activity summary::-webkit-details-marker {
        display: none;
      }
      li.tool summary:hover,
      li.activity summary:hover {
        background: var(--mm-raised);
      }
      .tool-icon {
        display: inline-flex;
        flex: none;
      }
      .tool-name {
        flex: none;
        font-weight: 600;
      }
      .tool-detail {
        flex: 0 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        font-family: var(--mm-mono, ui-monospace, monospace);
      }
      .tool-meta {
        flex: none;
        margin-left: auto;
        font-variant-numeric: tabular-nums;
      }
      li.tool .chevron,
      li.activity .chevron,
      li.turn-done > details > summary > .chevron {
        display: inline-flex;
        flex: none;
        transform: rotate(-90deg);
        transition: transform 0.15s;
      }
      li.tool:not(:has(.tool-meta)) summary .chevron {
        margin-left: auto;
      }
      details[open] > summary > .chevron {
        transform: none;
      }
      .tool-body {
        white-space: normal;
        margin: 4px 0 6px 20px;
        padding: 6px 8px;
        border: 1px solid var(--mm-border);
        border-radius: 6px;
        background: var(--mm-raised);
      }
      li.tool pre.tool-output {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        max-height: 240px;
        overflow: auto;
        margin: 4px 0;
        font-family: var(--mm-mono, ui-monospace, monospace);
      }
      li.tool ul.web-links {
        white-space: normal;
        margin: 4px 0;
        padding-left: 16px;
      }
      li.tool button.web-link {
        border: 0;
        background: none;
        padding: 0;
        font: inherit;
        color: var(--mm-accent, inherit);
        text-decoration: underline;
        cursor: pointer;
        text-align: left;
      }
      details.tasks {
        padding: 4px 12px;
        border-bottom: 1px solid var(--mm-border);
        font-size: 12px;
      }
      details.tasks summary {
        cursor: pointer;
        color: var(--mm-muted);
      }
      details.tasks ul {
        list-style: none;
        margin: 4px 0;
        padding: 0;
        max-height: 30vh;
        overflow-y: auto;
      }
      details.tasks li {
        display: flex;
        gap: 6px;
      }
      details.background li span {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      details.tasks li[data-status="completed"] {
        color: var(--mm-muted);
        text-decoration: line-through;
      }
      details.tasks li[data-status="in_progress"] {
        font-weight: 600;
      }
      li.thinking {
        font-size: 12px;
        color: var(--mm-muted);
        padding: 1px 8px;
        background: transparent;
      }
      li.thinking summary {
        cursor: pointer;
        font-style: italic;
      }
      li.thinking .message-text {
        margin-top: 4px;
        padding-left: 12px;
        border-left: 2px solid var(--mm-border);
      }
      .command-panel {
        padding: 6px 12px;
        border-bottom: 1px solid var(--mm-border);
      }
      .command-panel ul {
        list-style: none;
        margin: 4px 0;
        padding: 0;
        max-height: 40vh;
        overflow-y: auto;
      }
      .command-panel li {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        padding: 2px 0;
      }
      .command-panel li button {
        text-align: left;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      li.context {
        white-space: normal;
      }
      li.limit {
        white-space: normal;
        padding: 6px 8px;
        border-left: 2px solid var(--mm-accent);
      }
      li.limit button {
        margin-top: 6px;
      }
      li.turn-done {
        white-space: normal;
        padding: 0 0 6px;
        border-bottom: 1px solid var(--mm-border);
        border-radius: 0;
      }
      li.turn-done > details > summary {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 0;
        list-style: none;
        cursor: pointer;
        color: var(--mm-muted);
        font-size: 12px;
      }
      li.turn-done > details > summary::-webkit-details-marker {
        display: none;
      }
      li.turn-done > details > summary:hover {
        color: var(--mm-text);
      }
      li.turn-done > details > ul {
        display: grid;
        gap: 8px;
        margin: 6px 0 0;
        padding: 0;
        list-style: none;
      }
      li.new-mark {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 0;
        color: var(--mm-accent);
        font-size: 12px;
      }
      li.new-mark::after {
        content: "";
        flex: 1;
        border-top: 1px solid var(--mm-accent);
      }
      li.activity {
        /* The group template is indented; only the message items keep white-space. */
        white-space: normal;
        padding: 3px 8px;
        border-left: 2px solid var(--mm-accent);
        color: var(--mm-muted);
        font-size: 12px;
      }
      li.activity:has(> details) {
        border-left: none;
      }
      li.activity > details > summary {
        display: flex;
        align-items: center;
        gap: 6px;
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
        position: relative;
        display: grid;
        gap: 6px;
        padding: 8px 10px;
        background: var(--mm-surface);
        border: 1px solid var(--mm-border-strong);
        border-radius: 14px;
      }
      .commands {
        position: absolute;
        right: 0;
        bottom: calc(100% + 6px);
        left: 0;
        z-index: 3;
        max-height: min(280px, 45vh);
        overflow: auto;
        padding: 4px;
        border: 1px solid var(--mm-border);
        border-radius: 12px;
        background: var(--mm-pane);
        box-shadow: 0 4px 12px rgb(0 0 0 / 30%);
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
      .attachments {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .attachments li {
        display: flex;
        align-items: center;
        gap: 4px;
        max-width: 240px;
        padding: 2px 4px 2px 8px;
        font-size: 11px;
        border: 1px solid var(--mm-border);
        border-radius: 8px;
        background: var(--mm-pane);
      }
      .attachments span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .attachments button {
        padding: 0 4px;
        border: 0;
        background: transparent;
      }
      .composer-actions {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 2px;
        color: var(--mm-muted);
        font-size: 11px;
      }
      .composer-actions button {
        flex: none;
        border-radius: 9px;
      }
      .composer-actions button.icon:disabled {
        background: transparent;
      }
      .composer-send {
        display: flex;
        align-items: center;
        gap: 4px;
        margin-inline-start: auto;
      }
      .composer-send button.round {
        display: inline-grid;
        place-items: center;
        width: 28px;
        height: 28px;
        padding: 0;
        border: 0;
        border-radius: 50%;
        color: var(--mm-bg);
        background: var(--mm-text);
      }
      .composer-send button.round:hover:not(:disabled) {
        background: var(--mm-accent);
      }
      .composer-send button.round:disabled {
        color: var(--mm-muted);
        background: var(--mm-raised);
      }
      li.assistant code {
        font-family: ui-monospace, monospace;
      }
      li.assistant :not(pre) > code {
        padding: 1px 4px;
        border-radius: 4px;
        background: var(--mm-surface);
        border: 1px solid var(--mm-border);
        font-size: 0.9em;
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
        background: var(--mm-surface);
      }
      .permission > header {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-bottom: 8px;
        color: var(--mm-accent);
      }
      .permission > header strong {
        color: var(--mm-text);
      }
      .permission .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 8px;
      }
      .permission .actions button {
        border: 1px solid var(--mm-border-strong);
        border-radius: 6px;
        padding: 4px 10px;
      }
      .permission .actions button.primary {
        border-color: var(--mm-text);
        background: var(--mm-text);
        color: var(--mm-bg);
      }
      .permission .actions button.primary:hover:not(:disabled) {
        border-color: var(--mm-accent);
        background: var(--mm-accent);
      }
      .permission .reason {
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        margin: 0;
      }
      .permission pre {
        margin: 0 0 8px;
        padding: 8px 10px;
        border: 1px solid var(--mm-border);
        border-radius: 6px;
        background: var(--mm-raised);
        font-family: var(--mm-mono, ui-monospace, monospace);
        font-size: 12px;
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
      .permission .plan {
        overflow-wrap: anywhere;
      }
      .decision {
        padding: 4px 16px;
        color: var(--mm-muted);
        font-size: 12px;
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
    this.display = defaultDisplay;
    this.sessionId = "";
    this.receivedPromptId = "";
    this.completedPromptId = "";
    this.completedPromptFailed = false;
    this.subagentPolling = true;
    this.status = "idle";
    this.interrupted = false;
    this.reopening = false;
    this.messages = [];
    this.draft = "";
    this.attachments = [];
    this.savingAttachments = 0;
    this.sendError = "";
    this.sending = false;
    this.loadError = "";
    this.permissions = [];
    this.permissionFeedback = "";
    this.decisionRecords = [];
    this.deciding = false;
    this.waitingForms = [];
    this.commandIndex = 0;
    this.commandsDismissed = false;
    this.commandsOpen = false;
    this.interrupting = false;
    this.openPanel = "";
  }

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener(displayChangeEvent, this.onDisplayChange);
    this.display = loadDisplay();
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
    if (this.workingSince) this.startWorkingTick();
  }

  /**
   * Starts the turn clock when Claude starts working and stops it when the
   * turn ends. A wait for the user's answer stays part of the same turn.
   */
  private trackWorkingTime() {
    if (this.status === "working" && !this.workingSince) {
      this.workingSince = Date.now();
      this.startWorkingTick();
    } else if (this.status !== "working" && this.status !== "blocked") {
      this.workingSince = 0;
      clearInterval(this.workingTick);
      this.workingTick = undefined;
    }
  }

  private startWorkingTick() {
    clearInterval(this.workingTick);
    this.workingTick = setInterval(() => this.requestUpdate(), 1000);
  }

  override disconnectedCallback() {
    window.removeEventListener(displayChangeEvent, this.onDisplayChange);
    clearInterval(this.workingTick);
    this.workingTick = undefined;
    this.stopSubagentRefresh();
    for (const timer of this.sendTimers.values()) clearTimeout(timer);
    this.sendTimers.clear();
    this.permissionLoad++;
    this.unsubscribePermissions?.();
    this.unsubscribePermissions = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (typeof CSS !== "undefined" && "highlights" in CSS) {
      CSS.highlights.delete(this.searchName);
      CSS.highlights.delete(`${this.searchName}-current`);
    }
    super.disconnectedCallback();
  }

  private async refreshPermissions() {
    const load = ++this.permissionLoad;
    try {
      const permissions = await listPermissions(this.sessionId);
      if (this.permissionLoad !== load || !this.isConnected) return;
      if (this.permissions.length && !permissions.length && !this.deciding) {
        this.permissionFeedback = msg(
          "The permission request ended. Check the terminal if needed.",
        );
      }
      this.permissions = permissions;
    } catch {
      if (this.permissionLoad === load && this.isConnected) {
        this.permissions = [];
        this.permissionFeedback = msg(
          "Could not load the permission requests. Check the terminal.",
        );
      }
    }
  }

  /** Messages shown in the transcript; the task lists show above the input. */
  private get conversation() {
    return this.messages.filter(isShown);
  }

  private async decide(
    requestId: string,
    decision: PermissionDecision | Record<string, string[]>,
    reason = "",
  ) {
    const request = this.permissions.find(({ id }) => id === requestId);
    if (this.deciding || !request) return;
    if (new TextEncoder().encode(reason).length > maxDenyReasonBytes) {
      this.permissionFeedback = msg("Deny reasons can be at most 500 bytes.");
      return;
    }
    this.deciding = true;
    this.permissionFeedback = "";
    const conversation = this.conversation;
    const afterId = conversation[conversation.length - 1]?.id ?? "";
    try {
      if (typeof decision === "string") {
        await resolvePermission(this.sessionId, requestId, decision, reason);
        this.permissionFeedback = decision === "deny" ? msg("Sent deny.") : msg("Sent allow.");
        this.decisionRecords = [
          ...this.decisionRecords,
          { id: requestId, afterId, text: decisionText(request, decision), reason },
        ];
      } else {
        await answerQuestion(this.sessionId, requestId, decision);
        this.permissionFeedback = msg("Sent the selected answers.");
      }
    } catch {
      this.permissionFeedback = msg("Could not send the permission decision. Check the terminal.");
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
      this.loadError = errorText(err);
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
      this.newMarkId = undefined;
      this.marking = false;
      this.openTurns.clear();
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
        if (!this.following && !this.marking && isShown(m)) {
          this.newMarkId = m.id;
          this.marking = true;
        }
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
    this.marking = false;
    this.scrollToLatest();
    this.requestUpdate();
  }

  private onTranscriptScroll(event: Event) {
    const list = event.currentTarget as HTMLElement;
    const following = list.scrollHeight - list.scrollTop - list.clientHeight < 32;
    if (following === this.following) return;
    this.following = following;
    if (following) {
      this.unseenMessages = 0;
      this.marking = false;
    }
    this.requestUpdate();
  }

  /** Opens the search bar, or selects its query when it is already open (spec §4.6). */
  openSearch() {
    this.searchOpen = true;
    this.requestUpdate();
    void this.updateComplete.then(() =>
      this.renderRoot.querySelector("metamong-find-bar")?.focusInput(),
    );
  }

  private closeSearch = () => {
    this.searchOpen = false;
    this.searchRanges = [];
    this.paintSearch();
    this.requestUpdate();
    void this.updateComplete.then(() => this.focusComposer());
  };

  private setSearch(query: string) {
    this.search = query;
    this.searchIndex = 0;
    this.refreshSearch();
    this.revealSearchResult();
    this.requestUpdate();
  }

  private stepSearch(offset: number) {
    const count = this.searchRanges.length;
    if (!count) return;
    this.searchIndex = (this.searchIndex + offset + count) % count;
    this.paintSearch();
    this.revealSearchResult();
  }

  /** Finds the matches again in the visible text messages, keeping the current one. */
  private refreshSearch() {
    if (!this.searchOpen) return;
    const bodies = [
      ...this.renderRoot.querySelectorAll<HTMLElement>("li[data-chat-id] .message-text"),
      // Messages in a closed group or subagent list are hidden.
    ].filter((body) => !body.closest("details:not([open])"));
    this.searchRanges = findTextRanges(bodies, this.search);
    this.searchIndex = Math.min(this.searchIndex, Math.max(this.searchRanges.length - 1, 0));
    this.paintSearch();
  }

  /** Shows the matches with the CSS Custom Highlight API where WebKit has it. */
  private paintSearch() {
    const bar = this.renderRoot.querySelector("metamong-find-bar");
    if (bar) {
      bar.count = this.searchRanges.length;
      bar.index = this.searchRanges.length ? this.searchIndex : -1;
    }
    if (typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight !== "function")
      return;
    const current = this.searchRanges[this.searchIndex];
    if (this.searchRanges.length) {
      CSS.highlights.set(this.searchName, new Highlight(...this.searchRanges));
      CSS.highlights.set(`${this.searchName}-current`, new Highlight(current));
      this.adoptSearchStyle();
    } else {
      CSS.highlights.delete(this.searchName);
      CSS.highlights.delete(`${this.searchName}-current`);
    }
  }

  private searchStyle?: CSSStyleSheet;

  // A ::highlight() rule needs the literal name, and each chat has its own
  // name, so the rule is added per element.
  private adoptSearchStyle() {
    const root = this.shadowRoot;
    if (this.searchStyle || !root) return;
    this.searchStyle = new CSSStyleSheet();
    this.searchStyle.replaceSync(`
      ::highlight(${this.searchName}) { background-color: var(--mm-warn-bg); color: var(--mm-text); }
      ::highlight(${this.searchName}-current) { background-color: var(--mm-accent); color: var(--mm-text); }
    `);
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, this.searchStyle];
  }

  /** Scrolls the list so the current match is in the middle. */
  private revealSearchResult() {
    const range = this.searchRanges[this.searchIndex];
    if (range && this.unfoldAround(range.startContainer)) {
      void this.updateComplete.then(() => this.revealSearchResult());
      return;
    }
    const list = this.renderRoot.querySelector("ol");
    if (!range || !list || typeof range.getBoundingClientRect !== "function") return;
    this.following = false;
    const rect = range.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    list.scrollTop += rect.top - box.top - (list.clientHeight - rect.height) / 2;
  }

  focusComposer() {
    this.renderRoot.querySelector("textarea")?.focus();
  }

  /** Position in the sent-message history while recalling, or -1 for the user's own draft. */
  private recallIndex = -1;
  private recallDraft = "";

  /**
   * Replaces the draft with an earlier (step 1) or later (step -1) sent message when the caret
   * is on the first or last line. Returns whether it did.
   */
  private recallSent(step: 1 | -1, editor: HTMLTextAreaElement): boolean {
    const caret = editor.selectionStart;
    if (caret !== editor.selectionEnd) return false;
    // A hard line break settles it; otherwise check soft-wrapped lines too.
    const atEdge =
      step === 1
        ? !this.draft.slice(0, caret).includes("\n") && onFirstLine(editor, caret)
        : !this.draft.slice(caret).includes("\n") && onLastLine(editor, caret);
    if (!atEdge) return false;
    const sent = this.messages
      .filter(({ role, kind }) => role === "user" && kind === "text")
      .map(({ text }) => text)
      .reverse();
    const next = this.recallIndex + step;
    if (next < -1 || next >= sent.length) return false;
    if (this.recallIndex === -1) this.recallDraft = this.draft;
    this.recallIndex = next;
    this.draft = next === -1 ? this.recallDraft : sent[next];
    this.commandsDismissed = true;
    void this.updateComplete.then(() => {
      const end = step === 1 ? 0 : this.draft.length;
      editor.setSelectionRange(end, end);
    });
    return true;
  }

  private onInput(e: Event) {
    this.recallIndex = -1;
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
                label: kind === "skill" ? msg("Skill") : msg("Claude command"),
                description: description
                  ? msg(str`Found locally · ${description}`)
                  : msg("Found locally"),
                kind: kind === "skill" ? "skill" : "command",
              })),
          )
        : file === undefined
          ? undefined
          : searchSessionFiles(sessionId, file).then((paths) =>
              paths.map((path) => ({
                name: "@" + path,
                label: msg("File"),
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
            ? msg("Could not load the Claude command list.")
            : msg("Could not load the file list.");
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

  /** Why a command that needs a settled session cannot run now, or "" when it can. */
  private settledReason(): string {
    return (this.status === "idle" || this.status === "done") &&
      !this.waitingForms.length &&
      !this.permissions.length
      ? ""
      : msg("Finish the Claude response and permission requests first");
  }

  private commandUnavailable(command: Completion): string {
    switch (command.name) {
      case "/fork":
        return this.canFork &&
          (this.status === "idle" || this.status === "done" || this.status === "exited") &&
          !this.waitingForms.length
          ? ""
          : msg("Needs a conversation record with a finished response");
      case "/stop":
        return this.responding
          ? this.interrupting || this.deciding
            ? msg("Handling the current request")
            : ""
          : msg("No response to stop");
      case "/canvas":
        return this.waitingForms.length ? msg("A canvas form is waiting") : "";
      case "/mcp":
      case "/permissions":
        return this.status === "exited" ? msg("Reopen the session") : "";
      case "/rewind":
        if (!this.canFork) return msg("Needs a conversation record with a finished response");
        return this.settledReason();
      case "/compact":
      case "/clear":
      case "/plan":
      case "/context":
      case "/usage":
      case "/fast":
        return this.settledReason();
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
    } else if (command.name === "/rewind" || command.name === "/usage") {
      this.openPanel = command.name === "/rewind" ? "rewind" : "usage";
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
    if (
      (e.key === "ArrowUp" || e.key === "ArrowDown") &&
      !e.shiftKey &&
      !e.altKey &&
      !e.metaKey &&
      !e.ctrlKey
    ) {
      if (this.recallSent(e.key === "ArrowUp" ? 1 : -1, e.target as HTMLTextAreaElement))
        e.preventDefault();
      return;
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

  /** Whether Claude is working on a response or waiting for the user's answer. */
  private get responding() {
    return this.status === "working" || this.status === "blocked";
  }

  private get canSend() {
    const command = this.selectedCommand;
    if (command) return !this.commandUnavailable(command);
    return (
      this.canSubmitText &&
      !this.savingAttachments &&
      (this.draft.trim() !== "" || this.attachments.length > 0)
    );
  }

  /**
   * The draft followed by pasted text and a labelled list of attachment
   * paths, as it is sent. The label keeps a message of only attachments
   * from starting with "/", which Claude reads as a command.
   */
  private get composedDraft() {
    const pastes = this.attachments.flatMap((a) => (a.kind === "paste" ? [a.text] : []));
    const paths = this.attachments.flatMap((a) => (a.kind === "file" ? [a.path] : []));
    const parts = [this.draft.trimEnd(), ...pastes];
    if (paths.length) parts.push(["Attached files:", ...paths].join("\n"));
    return parts.filter((part) => part !== "").join("\n\n");
  }

  private nextAttachment = 0;

  private onPaste(e: ClipboardEvent) {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length) {
      e.preventDefault();
      void this.attachFiles(files);
      return;
    }
    const text = e.clipboardData?.getData("text/plain") ?? "";
    const lines = text.split("\n").length;
    if (text.length <= longPasteChars && lines <= longPasteLines) return;
    e.preventDefault();
    this.attachments = [
      ...this.attachments,
      { id: ++this.nextAttachment, kind: "paste", text, lines },
    ];
  }

  private onDragOver(e: DragEvent) {
    if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
  }

  private onDrop(e: DragEvent) {
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    void this.attachFiles(files);
  }

  private onPickFiles(e: Event) {
    const picker = e.target as HTMLInputElement;
    const files = [...(picker.files ?? [])];
    picker.value = "";
    void this.attachFiles(files);
  }

  private async attachFiles(files: File[]) {
    if (!files.length) return;
    if (this.status === "exited") {
      const names = files.map((f) => f.name).join(", ");
      this.sendError = msg(str`The session has ended, so ${names} cannot be attached.`);
      return;
    }
    this.sendError = "";
    const errors: string[] = [];
    this.savingAttachments++;
    try {
      for (const file of files) {
        if (file.size > maxAttachmentBytes) {
          errors.push(msg(str`${file.name} is over 20 MiB and cannot be attached.`));
          continue;
        }
        try {
          const path = await saveAttachment(this.sessionId, file);
          this.attachments = [
            ...this.attachments,
            { id: ++this.nextAttachment, kind: "file", name: file.name, path },
          ];
        } catch (err) {
          errors.push(`${file.name}: ${errorText(err)}`);
        }
      }
    } finally {
      this.savingAttachments--;
    }
    if (errors.length) this.sendError = errors.join(" ");
  }

  private removeAttachment(id: number) {
    this.attachments = this.attachments.filter((a) => a.id !== id);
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

  // Steering sends a queued message while Claude responds. Claude Code's own
  // queue is assumed to hand it to the running turn after the current tool
  // (spec §4.6, not verified live).
  private canSteerQueued(text: string) {
    return this.canSubmitText && this.status === "working" && isQueueableText(text);
  }

  private queueDraft() {
    const text = this.composedDraft;
    if (this.status !== "working" || this.savingAttachments || !isQueueableText(text)) return;
    this.queuedDrafts.push({ id: ++this.nextQueuedDraft, text });
    this.draft = "";
    this.attachments = [];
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
    this.sendError = msg("Receipt was not confirmed. Check the conversation, then send it again.");
    this.saveQueuedDrafts();
  }

  /** Claude's task list from its newest TodoWrite or Task tool record (spec §4.6). */
  private renderTasks() {
    const tasks = this.messages.findLast(({ kind }) => kind === "tasks")?.tasks ?? [];
    if (tasks.length === 0) return null;
    const done = tasks.filter(({ status }) => status === "completed").length;
    return html`<details class="tasks" .open=${done < tasks.length}>
      <summary>${msg(str`Task list ${done}/${tasks.length}`)}</summary>
      <ul>
        ${repeat(
          tasks,
          (task) => task.id,
          (task) =>
            html`<li data-status=${task.status}>
              ${taskMark(task.status)}
              <span>${task.text}</span>
            </li>`,
        )}
      </ul>
    </details>`;
  }

  /** Background commands and subagents Claude still runs (spec §4.6). */
  private renderBackground() {
    const tasks = this.messages.findLast(({ kind }) => kind === "background")?.background ?? [];
    if (tasks.length === 0) return null;
    const canStop = this.status === "working" || this.canSubmitText;
    const asked = this.askedTexts();
    return html`<details class="tasks background" open>
      <summary>${msg(str`Background tasks ${tasks.length}`)}</summary>
      <ul>
        ${repeat(
          tasks,
          (task) => task.id,
          (task) => {
            const requested = asked.has(stopTaskText(task.id));
            return html`<li>
              <span>${task.name}</span>
              <button
                type="button"
                ?disabled=${requested || !canStop}
                @click=${() => void this.stopBackground(task.id)}
              >
                ${requested ? msg("Stop requested") : msg("Stop")}
              </button>
            </li>`;
          },
        )}
      </ul>
    </details>`;
  }

  /** Texts already queued, being sent or in the conversation as my message. */
  private askedTexts() {
    return new Set([
      ...this.queuedDrafts.map(({ text }) => text),
      ...this.pendingMessages.map(({ text }) => text),
      ...this.messages
        .filter(({ role, kind }) => role === "user" && kind === "text")
        .map(({ text }) => text),
    ]);
  }

  // Metamong cannot end the task process itself, so it asks Claude to call
  // TaskStop. While Claude responds the request waits in the queue.
  private async stopBackground(id: string) {
    const text = stopTaskText(id);
    if (this.askedTexts().has(text)) return;
    if (this.status === "working") {
      this.queuedDrafts.push({ id: ++this.nextQueuedDraft, text });
      this.saveQueuedDrafts();
      this.requestUpdate();
      return;
    }
    await this.submitText(text, undefined, true);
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
      <summary>
        <span class="queue-icon">${queueIcon(14)}</span
        ><span>${msg(str`Queued messages · ${this.queuedDrafts.length}`)}</span
        ><span class="chevron">${chevronIcon(12, true)}</span>
      </summary>
      ${this.awaitingQueuedCompletion ? html`<small role="status">${msg("Checking that the response to the earlier queued message ended")}</small>` : null}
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
                this.sendError = msg(
                  "Could not confirm the earlier response ended. Check that Claude is waiting, then send.",
                );
                this.saveQueuedDrafts();
              }}
            >
              ${msg("Stop waiting for the end")}
            </button>`
          : null
      }
      <small>${msg("When Claude is waiting, you can send from the queue.")}</small>
      ${repeat(
        this.queuedDrafts,
        (draft) => draft.id,
        (draft, index) => {
          const pending = !!draft.receiptId;
          return html`
            <div class="queued-item">
              <textarea
                rows="1"
                aria-label=${msg(str`Queued message ${index + 1}`)}
                .value=${draft.text}
                ?readonly=${pending}
                @input=${(event: Event) => {
                  draft.text = (event.target as HTMLTextAreaElement).value;
                  this.saveQueuedDrafts();
                }}
              ></textarea>
              <div class="queued-actions">
                ${this.queuedAction(msg("Send now"), arrowUpIcon(14), pending || !this.canSendQueued(draft.text), () => this.sendQueued(draft))}
                ${
                  this.status === "working"
                    ? this.queuedAction(
                        msg("Steer into response"),
                        steerIcon(14),
                        pending || !this.canSteerQueued(draft.text),
                        () => this.steerQueued(draft),
                      )
                    : null
                }
                ${this.queuedAction(msg("Move to input"), pencilIcon(14), pending || !!this.draft || !draft.text.trim(), () => this.restoreQueuedDraft(index))}
                ${this.queuedAction(msg("Up"), chevronIcon(14, false), index === 0, () => this.moveQueuedDraft(index, -1))}
                ${this.queuedAction(msg("Down"), chevronIcon(14, true), index === this.queuedDrafts.length - 1, () => this.moveQueuedDraft(index, 1))}
                ${this.queuedAction(msg("Delete"), trashIcon(14), pending, () => this.removeQueuedDraft(index))}
              </div>
              ${pending ? html`<small>${msg("Waiting for receipt \u00b7 Not sent again while unconfirmed.")}</small>` : null}
              ${this.canReleaseQueuedReceipt(draft) ? html`<button type="button" @click=${() => this.releaseQueuedReceipt(draft)}>${msg("Stop waiting for receipt")}</button>` : null}
            </div>
          `;
        },
      )}
    </details>`;
  }

  /** An icon-only button in a queued message row, named by its label. */
  private queuedAction(label: string, icon: SVGTemplateResult, disabled: boolean, run: () => void) {
    return html`<button
      type="button"
      aria-label=${label}
      title=${label}
      ?disabled=${disabled}
      @click=${run}
    >
      ${icon}
    </button>`;
  }

  private get selectedCommand() {
    return slashCommands.find(({ name }) => name === this.draft.trim().toLowerCase());
  }

  private async send() {
    const text = this.composedDraft;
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

  private steerQueued(queued: QueuedDraft) {
    return this.sendQueued(queued, true);
  }

  private async sendQueued(queued: QueuedDraft, steer = false) {
    if (queued.receiptId) return;
    if (!(steer ? this.canSteerQueued(queued.text) : this.canSendQueued(queued.text))) return;
    queued.receiptId = crypto.randomUUID();
    // A steered message joins the running turn, so there is no own response end to wait for.
    if (!steer) this.awaitingQueuedCompletion = queued.receiptId;
    this.saveQueuedDrafts();
    if (!(await this.submitText(queued.text, queued.receiptId))) {
      if (this.awaitingQueuedCompletion === queued.receiptId) this.awaitingQueuedCompletion = "";
      queued.receiptId = undefined;
      this.saveQueuedDrafts();
    }
  }

  private async submitText(text: string, queuedReceipt?: string, keepDraft = !!queuedReceipt) {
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
    this.newMarkId = undefined;
    this.marking = false;
    const kept = { draft: this.draft, attachments: this.attachments };
    if (!keepDraft) {
      this.draft = "";
      this.attachments = [];
      this.recallIndex = -1;
    }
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
      if (!keepDraft) {
        if (!this.draft && !this.attachments.length) {
          this.draft = kept.draft;
          this.attachments = kept.attachments;
        } else this.failedDraft = text;
      }
      this.sendError = errorText(err);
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
      this.sendError = msg("Could not send the stop request. Check the terminal.");
    } finally {
      this.interrupting = false;
    }
  }

  private showTerminal() {
    this.dispatchEvent(new CustomEvent("show-terminal", { bubbles: true, composed: true }));
  }

  override render() {
    const matches = this.commandMatches;
    // The task list is shown above the input, not in the conversation.
    const conversation = this.conversation;
    const editsByTurnEnd = turnEdits(conversation);
    const workOf = finishedTurns(conversation, this.responding);
    const latest = conversation.at(-1);
    const contextTokens = this.messages.findLast(
      (message) => message.context_input_tokens,
    )?.context_input_tokens;
    const workingLabel =
      latest?.kind === "tool" && !latest.completed
        ? msg(str`${toolLabel(latest.tool_name)} running`)
        : msg("Claude is working");
    // The width is in ch, so both parts of the column also need the same text size.
    const column = styleMap({
      fontSize: fontSizes[this.display.fontSize],
      "--chat-width": chatWidths[this.display.width],
    });
    return html`
      <!-- One element in the first grid row so the list stays in the 1fr row. -->
      <div>
        ${
          this.status === "blocked" && !this.permissions.length && !this.waitingForms.length
            ? html`<div class="blocked" role="status">
                <span>${msg("Needs a check in the terminal")}</span>
                <button type="button" @click=${this.showTerminal}>${msg("Go to terminal")}</button>
              </div>`
            : null
        }
        ${this.renderCommandPanel()}
        ${
          this.loadError
            ? html`<div class="load">
                <p class="error" role="alert">
                  ${msg(str`Could not load the conversation. Earlier messages may be missing: ${this.loadError}`)}
                </p>
                <button type="button" @click=${() => this.load()}>
                  ${msg("Reload conversation")}
                </button>
              </div>`
            : null
        }
      </div>
      <div class="transcript">
        ${
          this.searchOpen
            ? html`<metamong-find-bar
                label=${msg("Search conversation")}
                inputLabel=${msg("Conversation search text")}
                .query=${this.search}
                @find-query=${(event: CustomEvent<string>) => this.setSearch(event.detail)}
                @find-step=${(event: CustomEvent<number>) => this.stepSearch(event.detail)}
                @find-close=${this.closeSearch}
              ></metamong-find-bar>`
            : null
        }
        ${this.renderJumpRail(conversation)}
        <ol style=${column} @scroll=${this.onTranscriptScroll}>
          ${repeat(
            foldTurns(groupActivity(conversation), workOf),
            (item) => item.id,
            (item) => html`
              ${holds(item.groups, this.newMarkId) ? this.renderNewMark() : null}
              ${
                item.turn
                  ? this.renderTurnWork(item.turn, item.groups, editsByTurnEnd)
                  : this.renderGroup(item.groups[0], editsByTurnEnd)
              }
            `,
          )}
          ${this.renderDecisions(
            this.decisionRecords.filter(
              ({ afterId }) => !conversation.some(({ id }) => id === afterId),
            ),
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
                    <summary>${msg("Subagent conversations")}</summary>
                    <div class="history-controls">
                      <select
                        aria-label=${msg("Subagent")}
                        @change=${(event: Event) => this.loadSubagent((event.target as HTMLSelectElement).value)}
                      >
                        <option value="">${msg("Choose conversation")}</option>
                        ${this.subagentIDs.map((id) => html`<option value=${id} ?selected=${id === this.selectedSubagent}>${id}</option>`)}
                      </select>
                      <button
                        type="button"
                        @click=${() => this.loadSubagent(this.selectedSubagent)}
                      >
                        ${msg("Refresh record")}
                      </button>
                      ${this.subagentStatus ? html`<small role="status">${this.subagentStatus}</small>` : null}
                    </div>
                    <ul aria-label=${msg("Subagent messages")}>
                      ${this.subagentMessages.map((message) => this.renderMessage(message))}
                    </ul>
                  </details>
                </li>`
              : null
          }
          ${this.pendingMessages.map(
            (pending) =>
              html`<li class="user">
                <div class="bubble">${pending.text}</div>
                <small role="status"
                  >${pending.state === "received" ? msg("Claude received") : pending.state === "sending" ? msg("Sending") : pending.state === "waiting" ? msg("Checking receipt") : msg("Receipt unconfirmed")}</small
                >
              </li>`,
          )}
          ${
            this.responding
              ? html`<li class="working" role="status">
                  <span class="spinner" aria-hidden="true"></span>
                  <span
                    >${
                      this.status === "working"
                        ? `${workingLabel} · ${elapsedText(Date.now() - this.workingSince)}`
                        : msg("Waiting for your answer")
                    }</span
                  >
                </li>`
              : null
          }
        </ol>
      </div>
      <form style=${column} @submit=${this.onSubmit}>
        ${this.renderInterrupted()} ${this.renderTasks()} ${this.renderBackground()}
        <div class="history-controls">
          ${
            !this.following
              ? html`<button type="button" @click=${this.followLatest}>
                  ${msg("Latest messages")}${this.unseenMessages ? msg(str` · ${this.unseenMessages} new`) : ""}
                </button>`
              : null
          }
        </div>
        ${repeat(
          this.waitingForms,
          ({ id }) => id,
          ({ id, title }) => html`
            <div class="permission">
              <span>${msg(str`Input request · ${title}`)}</span>
              <button
                type="button"
                @click=${() => this.dispatchEvent(new CustomEvent("show-form", { detail: id }))}
              >
                ${msg("Go to form")}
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
              : request.tool === "ExitPlanMode"
                ? this.renderPlan(request)
                : this.renderPermission(request),
        )}
        ${this.permissionFeedback ? html`<p class="load" role="status">${this.permissionFeedback}</p>` : null}
        <slot name="composer-panel"></slot>
        ${this.completionError && !this.commandsDismissed && !matches.length ? html`<small role="status">${this.completionError}</small>` : null}
        <div class="composer" @dragover=${this.onDragOver} @drop=${this.onDrop}>
          ${
            matches.length
              ? html`<div
                  id="slash-commands"
                  class="commands"
                  role="listbox"
                  aria-label=${msg("Commands")}
                >
                  ${this.completionError ? html`<small role="status" class="error">${this.completionError}</small>` : null}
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
                          <span
                            ><strong>${command.label}</strong> <code>${command.name}</code></span
                          >
                          <small>${this.commandUnavailable(command) || command.description}</small>
                        </button>`,
                  )}
                </div>`
              : null
          }
          ${this.renderAttachments()}
          <textarea
            aria-label=${msg("Message")}
            aria-controls=${matches.length ? "slash-commands" : ""}
            aria-activedescendant=${matches.length ? `slash-option-${this.commandIndex}` : ""}
            placeholder=${msg("Type a message")}
            .value=${this.draft}
            @input=${this.onInput}
            @keydown=${this.onKeydown}
            @paste=${this.onPaste}
          ></textarea>
          <div class="composer-actions">
            <button
              type="button"
              class="icon"
              aria-label=${msg("Attach")}
              title=${msg("Attach")}
              ?disabled=${this.status === "exited"}
              @click=${() => this.renderRoot.querySelector<HTMLInputElement>("input[type=file]")?.click()}
            >
              ${plusIcon(16)}
            </button>
            <button
              type="button"
              class="icon"
              aria-label=${msg("Commands")}
              title=${msg("Commands")}
              aria-expanded=${matches.length ? "true" : "false"}
              @click=${this.toggleCommands}
            >
              ${slashIcon(16)}
            </button>
            <button
              type="button"
              class="icon"
              aria-label=${msg("Choose file")}
              title=${msg("Choose file")}
              ?disabled=${this.status === "exited"}
              @click=${this.openFileSearch}
            >
              ${fileIcon(16)}
            </button>
            <input type="file" multiple hidden @change=${this.onPickFiles} />
            <metamong-usage-ring
              .usage=${this.usage}
              .contextTokens=${contextTokens ?? 0}
              .canOpenDetails=${!this.settledReason()}
              @open-context=${() => this.dispatchEvent(new CustomEvent("open-context"))}
            ></metamong-usage-ring>
            <div class="composer-send">
              ${
                this.status === "working"
                  ? html`<button
                      type="button"
                      class="icon"
                      aria-label=${msg("Add to queue")}
                      title=${msg("Add to queue")}
                      ?disabled=${
                        this.savingAttachments > 0 || !isQueueableText(this.composedDraft)
                      }
                      @click=${this.queueDraft}
                    >
                      ${queueIcon(16)}
                    </button>`
                  : null
              }
              <slot name="composer-model"></slot>
              ${
                this.responding
                  ? html`<button
                      type="button"
                      class="round"
                      aria-label=${msg("Stop response")}
                      title=${msg("Stop response")}
                      ?disabled=${this.interrupting || this.deciding}
                      @click=${this.interrupt}
                    >
                      ${stopIcon(16)}
                    </button>`
                  : null
              }
              <button
                type="submit"
                class="round"
                aria-label=${msg("Send")}
                title=${msg("Send")}
                ?disabled=${!this.canSend}
              >
                ${arrowUpIcon(16)}
              </button>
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
                ${msg("Restore unsent message")}
              </button>`
            : null
        }
      </form>
    `;
  }

  private renderAttachments() {
    if (!this.attachments.length) return null;
    return html`<ul class="attachments" aria-label=${msg("Attachments")}>
      ${this.attachments.map(
        (a) =>
          html`<li data-attachment>
            <span>${a.kind === "file" ? a.name : msg(str`Pasted text · ${a.lines} lines`)}</span>
            <button
              type="button"
              aria-label=${msg("Remove attachment")}
              @click=${() => this.removeAttachment(a.id)}
            >
              ×
            </button>
          </li>`,
      )}
    </ul>`;
  }

  private renderPermission(request: PermissionRequest) {
    const tool = request.tool ?? "Bash";
    const sessionLabel = sessionAllowLabel(request);
    return html`
      <section class="permission" aria-label=${msg(str`${tool} permission`)}>
        <header>${shieldIcon(14)}<strong>${msg(str`${tool} permission`)}</strong></header>
        <pre>${request.command}</pre>
        <input
          type="text"
          class="reason"
          aria-label=${msg("Deny reason")}
          placeholder=${msg("Deny reason (optional)")}
        />
        <div class="actions">
          <button
            type="button"
            class="primary"
            ?disabled=${this.deciding}
            @click=${() => this.decide(request.id, "allow")}
          >
            ${msg("Allow once")}
          </button>
          ${
            sessionLabel
              ? html`<button
                  type="button"
                  ?disabled=${this.deciding}
                  @click=${() => this.decide(request.id, "allow_session")}
                >
                  ${sessionLabel}
                </button>`
              : null
          }
          <button
            type="button"
            ?disabled=${this.deciding}
            @click=${(event: Event) => this.decide(request.id, "deny", cardReason(event))}
          >
            ${msg("Deny")}
          </button>
          <button type="button" ?disabled=${this.deciding} @click=${this.showTerminal}>
            ${msg("Check in terminal")}
          </button>
        </div>
      </section>
    `;
  }

  private renderPlan(request: PermissionRequest) {
    return html`
      <section class="permission" aria-label=${msg("Claude plan")}>
        <header>${shieldIcon(14)}<strong>${msg("Claude plan")}</strong></header>
        <div class="plan">${this.renderAnswer(request.command)}</div>
        <input
          type="text"
          class="reason"
          aria-label=${msg("Feedback on the plan")}
          placeholder=${msg("Feedback on the plan (optional)")}
        />
        <div class="actions">
          <button
            type="button"
            class="primary"
            ?disabled=${this.deciding}
            @click=${() => this.decide(request.id, "allow")}
          >
            ${msg("Approve plan")}
          </button>
          <button
            type="button"
            ?disabled=${this.deciding}
            @click=${(event: Event) => this.decide(request.id, "deny", cardReason(event))}
          >
            ${msg("Keep planning")}
          </button>
          <button type="button" ?disabled=${this.deciding} @click=${this.showTerminal}>
            ${msg("Check in terminal")}
          </button>
        </div>
      </section>
    `;
  }

  private renderDecisions(records: DecisionRecord[]) {
    return records.map(
      (record) =>
        html`<li class="decision" role="note">
          ${record.text}${record.reason ? html`<br /><small>${msg(str`Reason: ${record.reason}`)}</small>` : null}
        </li>`,
    );
  }

  private renderQuestion(request: PermissionRequest) {
    return html`<section class="permission" aria-label=${msg("Claude question")}>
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
            this.permissionFeedback = msg("Choose an answer for every question.");
            return;
          }
          void this.decide(request.id, Object.fromEntries(answers));
        }}
      >
        ${msg("Send answers")}
      </button>
      <button type="button" ?disabled=${this.deciding} @click=${this.showTerminal}>
        ${msg("Answer in terminal")}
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
      this.subagentStatus = msg("Loading subagent conversation");
      this.requestUpdate();
    }
    try {
      if (id) {
        const messages = await listSubagentMessages(this.sessionId, id);
        if (request !== this.subagentRequest) return;
        this.subagentMessages = messages;
        this.subagentStatus = messages.length ? "" : msg("No messages to show.");
      } else {
        const ids = await listSubagents(this.sessionId);
        if (request !== this.subagentRequest) return;
        this.subagentIDs = ids;
        this.subagentStatus = ids.length ? "" : msg("No saved subagent conversations.");
      }
    } catch {
      if (request !== this.subagentRequest) return;
      this.subagentStatus = msg("Could not load the subagent conversation.");
    }
    this.requestUpdate();
    this.scheduleSubagentRefresh();
  }

  /** One message, or a group of finished tools, with the notes that follow it. */
  private renderGroup(group: ChatMessage[], editsByTurnEnd: Map<string, FileEdits[]>) {
    return html`
      ${
        group.length === 1
          ? this.renderMessage(group[0], true)
          : html` <li class="activity">
              <details>
                <summary>
                  ${msg(str`Tool activity ${group.length}`)}${group.some((message) => message.is_error) ? msg(" \u00b7 includes failures") : ""}
                  <span class="chevron">${chevronIcon(12, true)}</span>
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
      ${this.renderDecisions(
        this.decisionRecords.filter(({ afterId }) => group.some(({ id }) => id === afterId)),
      )}
    `;
  }

  /** A finished turn's work, folded under a summary line with a rule below (spec §4.6). */
  private renderTurnWork(
    turn: FinishedTurn,
    groups: ChatMessage[][],
    editsByTurnEnd: Map<string, FileEdits[]>,
  ) {
    return html`<li class="turn-done">
      <details
        ?open=${this.openTurns.has(turn.answerId)}
        @toggle=${(event: Event) => {
          if ((event.currentTarget as HTMLDetailsElement).open) this.openTurns.add(turn.answerId);
          else this.openTurns.delete(turn.answerId);
        }}
      >
        <summary>
          ${turn.ms === undefined ? msg("Work done") : msg(str`${elapsedText(turn.ms)} work done`)}
          <span class="chevron">${chevronIcon(12, true)}</span>
        </summary>
        <ul>
          ${groups.map((group) => this.renderGroup(group, editsByTurnEnd))}
        </ul>
      </details>
    </li>`;
  }

  /** The line above the first message that arrived while I read earlier history. */
  private renderNewMark() {
    return html`<li class="new-mark" role="separator" aria-label=${msg("New messages")}>
      <span aria-hidden="true">${msg("New messages")}</span>
    </li>`;
  }

  private renderTurnEdits(files?: FileEdits[]) {
    if (!files?.length) return null;
    const added = files.reduce((sum, f) => sum + f.added, 0);
    const removed = files.reduce((sum, f) => sum + f.removed, 0);
    return html`<li class="turn-edits">
      <details>
        <summary>${msg(str`File changes ${files.length} · +${added} −${removed}`)}</summary>
        ${files.map(
          (file) =>
            html` <details>
              <summary>${file.file} · +${file.added} −${file.removed}</summary>
              ${file.previews.map((edit) => renderEditText(edit))}
            </details>`,
        )}
      </details>
    </li>`;
  }

  private renderCommandPanel() {
    if (this.openPanel === "rewind") {
      const choices = this.rewindList;
      return html`<section class="command-panel" aria-label=${msg("Rewind conversation")}>
        <p>
          ${msg(
            "Choose a message. A new tab opens with the conversation before it. This tab stays as it is, and files in the work folder are not restored.",
          )}
        </p>
        ${
          choices.length
            ? html`<ul>
                ${choices.map(
                  ({ message, answerId }) =>
                    html`<li>
                      <button
                        type="button"
                        @click=${() => {
                          this.openPanel = "";
                          this.dispatchEvent(new CustomEvent("fork-session", { detail: answerId }));
                        }}
                      >
                        ${message.text}
                      </button>
                    </li>`,
                )}
              </ul>`
            : html`<p role="status">
                ${msg("No message to rewind to. A message needs a Claude answer before it.")}
              </p>`
        }
        <button type="button" @click=${this.closePanel}>${msg("Close")}</button>
      </section>`;
    }
    if (this.openPanel === "usage") {
      const limits = this.usage?.rate_limits;
      return html`<section class="command-panel" aria-label=${msg("Account usage")}>
        ${
          limits?.five_hour || limits?.seven_day
            ? html`<ul>
                ${renderRateDetail(msg("5 hours"), limits.five_hour)}
                ${renderRateDetail(msg("7 days"), limits.seven_day)}
              </ul>`
            : html`<p role="status">
                <strong>${msg("No usage information")}</strong>
                ${msg(
                  "Claude reports usage after its first API response, and only for accounts that support it.",
                )}
              </p>`
        }
        <button type="button" @click=${this.closePanel}>${msg("Close")}</button>
      </section>`;
    }
    return null;
  }

  private closePanel() {
    this.openPanel = "";
    this.focusComposer();
  }

  // The app quit while Claude was replying (spec §4.6). Continuing asks the
  // session to reopen and, once Claude is ready, to send a continue message.
  private renderInterrupted() {
    if (this.status !== "exited" || !this.interrupted) return nothing;
    return html`<p class="interrupted" role="status">
      ${msg("Claude was replying when the app quit.")}
      <button type="button" ?disabled=${this.reopening} @click=${this.continueInterrupted}>
        ${msg("Reopen and continue")}
      </button>
    </p>`;
  }

  private continueInterrupted() {
    this.reopening = true;
    const detail: ReopenRequest = {
      settled: (ok) => {
        if (!ok) this.reopening = false;
      },
    };
    this.dispatchEvent(new CustomEvent("continue-interrupted", { detail }));
  }

  // Claude's usage-limit notice. Only the last message of the main chat
  // offers to continue (spec §4.6); the app does not check the reset time.
  private renderLimit(m: ChatMessage, mainConversation: boolean) {
    const last = mainConversation && this.conversation.at(-1)?.id === m.id;
    return html`<li data-message class="limit" role="status">
      <strong>${msg("Usage limit")}</strong>
      <div class="message-text">${m.text}</div>
      ${
        last
          ? html`<button
              ?disabled=${!this.canSendQueued("continue")}
              @click=${() => void this.submitText("continue", undefined, true)}
            >
              ${msg("Continue")}
            </button>`
          : nothing
      }
    </li>`;
  }

  private renderMessage(m: ChatMessage, mainConversation = false) {
    if (m.kind === "compact")
      return html`<li data-message class="activity">${msg("Conversation summarized")}</li>`;
    if (m.kind === "thinking")
      return html`<li data-message class="thinking">
        <details>
          <summary>${msg("Thinking")}</summary>
          <div class="message-text">${m.text}</div>
        </details>
      </li>`;
    if (m.kind === "limit") return this.renderLimit(m, mainConversation);
    if (m.kind === "context")
      return html`<li data-message class="context">
        <strong>${msg("Context usage")}</strong>
        <div class="message-text">${this.renderAnswer(m.text)}</div>
      </li>`;
    if (m.kind === "tool") {
      // One line: the list keeps white-space, so no template whitespace inside.
      const cls = m.is_error ? "tool failed" : "tool";
      const subagent = isSubagentTool(m.tool_name);
      const label = toolLabel(m.tool_name);
      const name = m.is_error
        ? msg(str`${label} (failed)`)
        : subagent && !m.completed
          ? msg(str`${label} running`)
          : label;
      const meta = [
        m.duration_ms ? durationText(m.duration_ms) : "",
        m.exit_code != null ? msg(str`Exit code ${m.exit_code}`) : "",
      ]
        .filter(Boolean)
        .join(" · ");
      const running = !m.completed && !m.is_error && this.responding;
      // No template whitespace: the row keeps white-space, so spaces go inside the parts.
      const icon = running
        ? html`<span class="spinner" aria-hidden="true"></span>`
        : html`<span class="tool-icon">${toolIcon(m.tool_name)}</span>`;
      const detail = m.detail ? html`<span class="tool-detail"> ${m.detail}</span>` : null;
      const metaPart = meta ? html`<span class="tool-meta"> ${meta}</span>` : null;
      const line = html`${icon}<span class="tool-name">${name}</span>${detail}${metaPart}`;
      const outcome = subagent
        ? m.is_error
          ? msg("Subagent failed")
          : msg("Subagent finished")
        : m.is_error
          ? msg("Tool failed")
          : msg("Tool finished");
      if (m.completed) {
        return html`<li data-message class=${cls}>
          <details>
            <summary>${line}<span class="chevron">${chevronIcon(12, true)}</span></summary>
            <div class="tool-body">
              <div>${outcome}</div>
              ${
                m.changed_paths?.length
                  ? html`<div>
                      ${msg("File changes seen while running")}
                      <ul>
                        ${m.changed_paths.map((path) => html`<li>${path}</li>`)}
                      </ul>
                    </div>`
                  : null
              }
              ${m.input_fields?.length ? html`<div>${msg(str`Input fields · ${m.input_fields.join(", ")}`)}</div>` : null}
              ${m.result_bytes ? html`<div>${msg(str`Result size · ${m.result_bytes.toLocaleString()} bytes`)}</div>` : null}
              ${m.output ? html`<pre class="tool-output">${m.output}</pre>` : null}
              ${
                m.links?.some((link) => isWebURL(link.url))
                  ? html`<ul class="web-links" aria-label=${msg("Search results")}>
                      ${m.links
                        .filter((link) => isWebURL(link.url))
                        .map(
                          (link) =>
                            html`<li>
                              <button
                                type="button"
                                class="web-link"
                                title=${link.url}
                                @click=${() => this.openLink(link.url)}
                              >
                                ${link.title || link.url}
                              </button>
                            </li>`,
                        )}
                    </ul>`
                  : null
              }
              ${
                m.edit
                  ? html`<div class="code-block">
                      <strong>${m.edit.file}</strong>
                      ${renderEditText(m.edit)}
                    </div>`
                  : null
              }
            </div>
          </details>
        </li>`;
      }
      return html`<li data-message class=${cls}>${line}</li>`;
    }
    const body = m.role === "assistant" ? this.renderAnswer(m.text) : m.text;
    const foldable = m.role === "user" && isLongUserText(m.text);
    const folded = foldable && !this.unfolded.has(m.id);
    return html`<li
      data-message
      data-chat-id=${m.id}
      class=${m.role}
      tabindex=${m.role === "user" ? "-1" : nothing}
    >
      ${
        m.role === "user"
          ? html`<div class="bubble">
              <div class=${folded ? "message-text folded" : "message-text"}>${body}</div>
              ${
                foldable
                  ? html`<button type="button" class="fold" @click=${() => this.toggleFold(m.id)}>
                      ${folded ? msg("Show all") : msg("Fold")}
                    </button>`
                  : null
              }
            </div>`
          : html`<div class="message-text">${body}</div>`
      }
      ${
        m.role === "assistant"
          ? this.renderAnswerActions(m, mainConversation)
          : this.renderUserActions(m, mainConversation)
      }
    </li>`;
  }

  /** Unfolds the folded message holding node; returns whether it did (spec §4.6). */
  private unfoldAround(node: Node) {
    const element = node instanceof Element ? node : node.parentElement;
    const id = element?.closest(".message-text.folded")?.closest<HTMLElement>("li[data-chat-id]")
      ?.dataset.chatId;
    if (!id) return false;
    this.unfolded.add(id);
    this.requestUpdate();
    return true;
  }

  /**
   * The jump rail on the right edge of the conversation: one mark per message
   * of mine, shown once there are two or more. Hovering a mark shows its first line.
   */
  private renderJumpRail(conversation: ChatMessage[]) {
    const mine = conversation.filter(({ role, kind }) => role === "user" && kind === "text");
    if (mine.length < 2) return null;
    return html`<nav class="jump-rail" aria-label=${msg("Jump to my message")}>
      ${mine.map((m, i) => {
        const label = `${String(i + 1)}. ${jumpPreview(m.text)}`;
        return html`<button type="button" aria-label=${label} @click=${() => this.jumpTo(m.id)}>
          <span aria-hidden="true">${label}</span>
        </button>`;
      })}
    </nav>`;
  }

  private onDisplayChange = (event: Event) => {
    this.display = parseDisplay((event as CustomEvent<unknown>).detail);
  };

  private jumpTo(id: string) {
    const item = [...this.renderRoot.querySelectorAll<HTMLElement>("li[data-chat-id]")].find(
      (li) => li.dataset.chatId === id,
    );
    if (!item) return;
    item.scrollIntoView({ block: "start" });
    item.focus({ preventScroll: true });
  }

  private toggleFold(id: string) {
    if (!this.unfolded.delete(id)) this.unfolded.add(id);
    this.requestUpdate();
  }

  /** Whether a finished main-conversation response can open in a new tab. */
  private canOpenFork(mainConversation: boolean) {
    return (
      mainConversation &&
      this.canFork &&
      (this.status === "idle" || this.status === "done" || this.status === "exited") &&
      !this.waitingForms.length
    );
  }

  private renderUserActions(m: ChatMessage, mainConversation: boolean) {
    const answerId = this.canOpenFork(mainConversation) ? this.rewindTargets.get(m.id) : undefined;
    if (!m.at && !answerId) return null;
    return html`<div class="message-actions">
      ${renderMessageTime(m.at)}
      ${
        answerId
          ? html`<button
              type="button"
              class="icon"
              aria-label=${msg("Rewind to before this message (new tab)")}
              title=${msg("Rewind to before this message (new tab)")}
              @click=${() => this.dispatchEvent(new CustomEvent("fork-session", { detail: answerId }))}
            >
              ${rewindIcon(16)}
            </button>`
          : null
      }
    </div>`;
  }

  /** Opens a web search link in the default browser; the app view never navigates. */
  private openLink(url: string) {
    openURL(url).catch((err: unknown) => {
      this.sendError = msg(str`Could not open the link: ${errorText(err)}`);
    });
  }

  private renderAnswerActions(m: ChatMessage, mainConversation: boolean) {
    const canFork = this.canOpenFork(mainConversation);
    const copied = this.copiedAnswer?.id === m.id ? this.copiedAnswer : undefined;
    const copyLabel = copied
      ? copied.ok
        ? msg("Copied")
        : msg("Copy failed")
      : msg("Copy answer");
    return html`<div
      class=${copied ? "message-actions answer-actions shown" : "message-actions answer-actions"}
    >
      ${renderMessageTime(m.at)}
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
              aria-label=${msg("Open up to this answer in a new tab")}
              title=${msg("Open up to this answer in a new tab")}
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
        <div class="code-header">
          <small>${blocks[index - 1]}</small>
          <button
            type="button"
            aria-label=${msg("Copy code")}
            title=${msg("Copy code")}
            @click=${async (event: Event) => {
              const button = event.currentTarget as HTMLButtonElement;
              let ok = true;
              try {
                await navigator.clipboard.writeText(block);
              } catch {
                ok = false;
              }
              const label = ok ? msg("Copied") : msg("Copy failed");
              button.setAttribute("aria-label", label);
              button.title = label;
              button.classList.toggle("copied", ok);
            }}
          >
            <span class="when-idle">${copyIcon(14)}</span
            ><span class="when-copied">${checkIcon(14)}</span>
          </button>
          <button
            type="button"
            aria-label=${msg("Wrap lines")}
            title=${msg("Wrap lines")}
            aria-pressed="false"
            @click=${(event: Event) => {
              const button = event.currentTarget as HTMLButtonElement;
              const wrapped =
                button.closest(".code-block")?.querySelector("pre")?.classList.toggle("wrapped") ??
                false;
              button.setAttribute("aria-pressed", String(wrapped));
            }}
          >
            ${wrapIcon(14)}
          </button>
        </div>
        <pre><code>${highlightCode(blocks[index - 1], block)}</code></pre>
      </div>`;
    });
  }
}

/** Shows a message's local time, with the full date on hover. */
function renderMessageTime(at?: string) {
  const time = at ? new Date(at) : null;
  if (!time || Number.isNaN(time.getTime())) return null;
  return html`<time datetime=${at} title=${time.toLocaleString()}
    >${time.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time
  >`;
}

/**
 * The main-conversation messages /rewind offers, newest first, each with the
 * Claude answer right before it (spec §4.6).
 */
function rewindChoices(messages: ChatMessage[]) {
  const choices: { message: ChatMessage; answerId: string }[] = [];
  let answerId = "";
  for (const m of messages) {
    if (m.kind !== "text") continue;
    if (m.role === "assistant") {
      answerId = m.id;
      continue;
    }
    if (m.role === "user" && answerId && m.text.trim()) choices.push({ message: m, answerId });
    answerId = "";
  }
  return choices.reverse();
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
              image.replaceWith(document.createTextNode(msg("Could not load the image.")));
          },
          { once: true },
        );
        image.src = url.href;
        preview.append(image);
        button.setAttribute("aria-expanded", "true");
      }}
    >
      ${msg(str`Image preview · ${alt || msg("image")} (${url.hostname})`)}</button
    ><span role="status"></span>
  </span>`;
}

type EditPreview = NonNullable<ChatMessage["edit"]>;

function renderEditText(edit: EditPreview) {
  const changes = diffLines(edit.before, edit.after, { maxEditLength: 512 });
  if (changes) {
    return html`<div class="edit-diff" aria-label=${msg("Line changes")}>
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
  return html`<div>${msg("Before")}</div>
    <pre><code>${edit.before}</code></pre>
    <div>${msg("After")}</div>
    <pre><code>${edit.after}</code></pre>`;
}

/** Elapsed time as "12s" or "1m 05s". */
function elapsedText(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return msg(str`${seconds}s`);
  const rest = String(seconds % 60).padStart(2, "0");
  return msg(str`${Math.floor(seconds / 60)}m ${rest}s`);
}

/** One file's changes in a turn: summed line counts and the previews recorded. */
interface FileEdits {
  file: string;
  added: number;
  removed: number;
  previews: EditPreview[];
}

/** The files each user turn changed, keyed by the turn's last message ID. */
function turnEdits(messages: ChatMessage[]) {
  const byEnd = new Map<string, FileEdits[]>();
  let last: string | undefined;
  let files = new Map<string, FileEdits>();
  for (const message of messages) {
    if (message.role === "user" && message.kind === "text") {
      if (last && files.size) byEnd.set(last, [...files.values()]);
      files = new Map();
    }
    const file = message.change?.file ?? message.edit?.file;
    if (message.completed && !message.is_error && file) {
      const entry = files.get(file) ?? { file, added: 0, removed: 0, previews: [] };
      entry.added += message.change?.added ?? 0;
      entry.removed += message.change?.removed ?? 0;
      if (message.edit) entry.previews.push(message.edit);
      files.set(file, entry);
    }
    last = message.id;
  }
  if (last && files.size) byEnd.set(last, [...files.values()]);
  return byEnd;
}

/** Only http and https links open from the chat (docs/security.md §3). */
function isWebURL(url: string) {
  return /^https?:\/\//i.test(url);
}

/** A tool's run time: "350ms" under a second, else as elapsedText. */
function durationText(ms: number) {
  return ms < 1000 ? msg(str`${ms}ms`) : elapsedText(ms);
}

/** A finished turn whose work folds under one summary line above its answer. */
/** Whether a message shows in the transcript; task lists show above the input instead. */
function isShown({ kind }: ChatMessage) {
  return kind !== "tasks" && kind !== "background";
}

/** Whether any group holds the message with this id. */
function holds(groups: ChatMessage[][], id: string | undefined) {
  return id !== undefined && groups.some((group) => group.some((m) => m.id === id));
}

interface FinishedTurn {
  answerId: string;
  /** The turn's run time, if both ends have a time and the answer is not timed first. */
  ms?: number;
}

/**
 * The finished turns with tool or thinking messages before their answer, keyed
 * by the ID of each message between the question and the answer.
 */
function finishedTurns(messages: ChatMessage[], responding: boolean) {
  const workOf = new Map<string, FinishedTurn>();
  let start: ChatMessage | undefined;
  let work: ChatMessage[] = [];
  const close = (end: ChatMessage | undefined) => {
    if (!start || end?.role !== "assistant" || end.kind !== "text") return;
    const steps = work.slice(0, -1);
    if (!steps.some(({ kind }) => kind === "tool" || kind === "thinking")) return;
    const ms = Date.parse(end.at ?? "") - Date.parse(start.at ?? "");
    const turn = { answerId: end.id, ms: ms >= 0 ? ms : undefined };
    for (const step of steps) workOf.set(step.id, turn);
  };
  for (const message of messages) {
    if (message.role === "user" && message.kind === "text") {
      close(work.at(-1));
      start = message;
      work = [];
    } else if (start) {
      work.push(message);
    }
  }
  if (!responding) close(work.at(-1));
  return workOf;
}

/**
 * The conversation's groups, with each finished turn's work groups gathered
 * into one item under that turn.
 */
function foldTurns(groups: ChatMessage[][], workOf: Map<string, FinishedTurn>) {
  const items: { id: string; groups: ChatMessage[][]; turn?: FinishedTurn }[] = [];
  for (const group of groups) {
    const turn = workOf.get(group[0].id);
    const previous = items.at(-1);
    if (turn && previous?.turn === turn) previous.groups.push(group);
    else items.push({ id: turn ? `turn:${turn.answerId}` : group[0].id, groups: [group], turn });
  }
  return items;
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

/** The status mark each task list item shows (spec §4.6). */
/** The message asking Claude to stop a background task (spec §4.6). */
function stopTaskText(id: string) {
  return `Stop the background task ${id} with TaskStop.`;
}

function taskMark(status: string) {
  const [glyph, label] =
    status === "completed"
      ? ["\u2713", msg("Done")]
      : status === "in_progress"
        ? ["\u25cf", msg("In progress")]
        : ["\u25cb", msg("Pending")];
  return html`<span role="img" aria-label=${label}>${glyph}</span>`;
}

/** Metamong's own tools, named by what they do (docs/frontend.md §1). */
const ownTools = new Map([
  ["mcp__metamong__render_ui", () => msg("Draw screen")],
  ["mcp__metamong__request_input", () => msg("Input request")],
]);

/** The name a tool message shows: a meaning for Metamong tools, "server · tool" for other MCP tools. */
function toolLabel(name: string): string {
  if (isSubagentTool(name)) return msg("Subagent");
  const own = ownTools.get(name);
  if (own) return own();
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  return mcp ? `${mcp[1]} · ${mcp[2]}` : name;
}

/** The icon a tool row shows for the kind of work the tool does. */
function toolIcon(name: string) {
  if (isSubagentTool(name)) return sparkleIcon(14);
  if (ownTools.has(name)) return screenIcon(14);
  if (name.startsWith("mcp__")) return plugIcon(14);
  switch (name) {
    case "Bash":
    case "BashOutput":
      return terminalIcon(14);
    case "Read":
    case "Write":
      return fileIcon(14);
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return pencilIcon(14);
    case "Grep":
    case "Glob":
    case "ToolSearch":
      return searchIcon(14);
    case "WebSearch":
    case "WebFetch":
      return globeIcon(14);
    default:
      return wrenchIcon(14);
  }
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

/** Returns the transcript record text for a permission decision. */
function decisionText(request: PermissionRequest, decision: PermissionDecision) {
  if (request.tool === "ExitPlanMode") {
    return decision === "deny" ? msg("Kept planning") : msg("Approved the plan");
  }
  const first = request.command.split("\n", 1)[0];
  const label = `${request.tool ?? "Bash"} · ${first.length > 80 ? `${first.slice(0, 80)}…` : first}`;
  switch (decision) {
    case "allow_session":
      return msg(str`Allowed for the session · ${label}`);
    case "deny":
      return msg(str`Denied · ${label}`);
    default:
      return msg(str`Allowed · ${label}`);
  }
}

/** Returns the session allow button label for a request, or "" if none. */
function sessionAllowLabel(request: PermissionRequest) {
  if (!request.session_allow) return "";
  return (request.tool ?? "Bash") === "Bash"
    ? msg("Allow this command for the session")
    : msg("Allow file edits for the session");
}

/** Reads the reason input in the card that holds the clicked button. */
function cardReason(event: Event) {
  return (
    (event.currentTarget as HTMLElement).closest("section")?.querySelector("input")?.value.trim() ??
    ""
  );
}

/** A user message over this many characters or lines folds to six lines (spec §4.6). */
const foldChars = 600;
const foldLines = 10;

/** Whether a user message is long enough to fold (spec §4.6). */
function isLongUserText(text: string) {
  return text.length > foldChars || text.split("\n").length > foldLines;
}

const jumpPreviewChars = 60;

/** The first non-empty line of a message, clipped for the jump list. */
function jumpPreview(text: string) {
  const line =
    text
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part !== "") ?? "";
  return line.length > jumpPreviewChars ? `${line.slice(0, jumpPreviewChars)}\u2026` : line;
}
