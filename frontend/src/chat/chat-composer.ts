import { msg, str } from "@lit/localize";
import { html, type TemplateResult } from "lit";
import {
  arrowUpIcon,
  checkIcon,
  chevronIcon,
  plusIcon,
  shieldIcon,
  stopIcon,
  terminalIcon,
} from "../lib/icons";
import type {
  ComposerCommand,
  ForkMessage,
  ModelOption,
  PermissionRequest,
  SessionInfo,
} from "../lib/wails";
import type { PromptSnippet } from "../lib/prompt-snippets";
import { PERMISSION_MODES, THINKING_LEVELS, type ComposerMenu } from "./chat-commands";

export interface AttachmentPreview {
  name: string;
  path: string;
  previewUrl?: string;
}

export interface CardRefChip {
  id: string;
  title: string;
  reference: string;
}

export interface ChatComposerRenderCtx {
  session?: SessionInfo;
  working: boolean;
  closed: boolean;
  exited: boolean;
  sending: boolean;
  draft: string;
  attachments: AttachmentPreview[];
  cardRefs: CardRefChip[];
  queuedMessages: string[];
  snippets: PromptSnippet[];
  snippetTitle: string;
  snippetContent: string;
  expandedComposer: boolean;
  draggingFiles: boolean;
  openMenu: ComposerMenu;
  models: ModelOption[];
  showForkMenu: boolean;
  forkCandidates: ForkMessage[];
  slashItems: ComposerCommand[];
  slashIndex: number;
  mentionActive: boolean;
  mentionFiles: string[];
  mentionIndex: number;
  hashActive: boolean;
  hashSnippets: PromptSnippet[];
  hashIndex: number;
  pendingSnippet?: PromptSnippet;
  pendingSnippetVars: string[];
  pendingSnippetValues: Record<string, string>;
  permissions: PermissionRequest[];
  denyReasons: Record<string, string>;
  onDenyReason: (id: string, reason: string) => void;
  onPermissionDecision: (req: PermissionRequest, decision: string) => void;
  onFork: (entryId: string) => void;
  onMentionHover: (idx: number) => void;
  onMentionSelect: (file: string) => void;
  onHashHover: (idx: number) => void;
  onHashSelect: (snippet: PromptSnippet) => void;
  onPendingSnippetVarChange: (name: string, value: string) => void;
  onApplyPendingSnippet: () => void;
  onCancelPendingSnippet: () => void;
  onSlashHover: (idx: number) => void;
  onSlashSelect: (cmd: ComposerCommand) => void;
  onFiles: (files: FileList) => void;
  onRemoveAttachment: (idx: number) => void;
  onRemoveCardRef: (id: string) => void;
  onRemoveQueued: (idx: number) => void;
  onMoveQueued: (idx: number, delta: -1 | 1) => void;
  onEditQueued: (idx: number) => void;
  onSteerQueued: (idx: number) => void;
  onSelectSnippet: (snippet: PromptSnippet) => void;
  onSnippetTitleChange: (val: string) => void;
  onSnippetContentChange: (val: string) => void;
  onAddSnippet: () => void;
  onDeleteSnippet: (id: string) => void;
  onToggleExpandComposer: () => void;
  onSetDraggingFiles: (dragging: boolean) => void;
  onInput: (e: Event) => void;
  onKeyDown: (e: KeyboardEvent) => void;
  onPaste: (e: ClipboardEvent) => void;
  onToggleMenu: (menu: ComposerMenu) => void;
  onSelectModel: (provider: string, modelId: string) => void;
  onSelectThinking: (level: string) => void;
  onSelectPermissionMode: (mode: string) => void;
  onSend: (mode: "send" | "steer" | "queue") => void;
  onStop: () => void;
}

/** Renders pending tool/command permission approval cards above the composer. */
export function renderPermissionsPanel(ctx: ChatComposerRenderCtx): TemplateResult | "" {
  if (ctx.permissions.length === 0) return "";
  return html`
    <div class="permissions">
      ${ctx.permissions.map(
        (p) => html`
          <div class="perm-card">
            <div class="perm-title">${p.title || p.tool || msg("Permission required")}</div>
            ${p.detail ? html`<pre class="perm-detail">${p.detail}</pre>` : ""}
            <input
              class="perm-reason"
              type="text"
              placeholder=${msg("Optional deny reason")}
              .value=${ctx.denyReasons[p.id] ?? ""}
              @input=${(e: Event) => {
                ctx.onDenyReason(p.id, (e.target as HTMLInputElement).value);
              }}
            />
            <div class="perm-actions">
              <button class="btn-primary" @click=${() => ctx.onPermissionDecision(p, "allow")}>
                ${msg("Allow once")}
              </button>
              <button @click=${() => ctx.onPermissionDecision(p, "allow_session")}>
                ${msg("Allow for session")}
              </button>
              <button class="btn-danger" @click=${() => ctx.onPermissionDecision(p, "deny")}>
                ${msg("Deny")}
              </button>
            </div>
          </div>
        `,
      )}
    </div>
  `;
}

function renderEffortBars(bars: number): TemplateResult {
  return html`<span class="effort-bars" aria-hidden="true">
    <span class="bar b1 ${bars >= 1 ? "on" : ""}"></span>
    <span class="bar b2 ${bars >= 2 ? "on" : ""}"></span>
    <span class="bar b3 ${bars >= 3 ? "on" : ""}"></span>
  </span>`;
}

function renderSlashMenu(ctx: ChatComposerRenderCtx): TemplateResult | "" {
  const items = ctx.slashItems;
  if (items.length === 0) return "";
  const activeIdx = Math.min(ctx.slashIndex, items.length - 1);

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
              @mouseenter=${() => ctx.onSlashHover(i)}
              @mousedown=${(e: MouseEvent) => {
                e.preventDefault();
                ctx.onSlashSelect(c);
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

function renderComposerPopover(ctx: ChatComposerRenderCtx): TemplateResult | "" {
  if (ctx.openMenu === "none") return "";
  const curProvider = ctx.session?.provider ?? "";
  const curModel = ctx.session?.model_id ?? "";
  const curThinking = ctx.session?.thinking_level || "medium";
  const curPerm = ctx.session?.permission_mode || "auto";

  if (ctx.openMenu === "model") {
    return html`
      <div class="popover model-popover" role="dialog" aria-label=${msg("Model settings")}>
        <div class="pop-section">
          <div class="pop-label">${msg("Model")}</div>
          <div class="model-option-list" role="listbox" aria-label=${msg("Model")}>
            ${
              ctx.models.length === 0
                ? html`<div class="model-opt active" role="option" aria-selected="true">
                    <span class="model-opt-main">
                      <span class="model-opt-name">
                        ${ctx.session?.model_name || curModel || msg("Default")}
                      </span>
                      ${curProvider ? html`<span class="model-opt-prov">${curProvider}</span>` : ""}
                    </span>
                    <span class="model-opt-check">${checkIcon(13)}</span>
                  </div>`
                : ctx.models.map((m) => {
                    const selected = m.provider === curProvider && m.id === curModel;
                    return html`
                      <button
                        type="button"
                        role="option"
                        class="model-opt ${selected ? "active" : ""}"
                        data-model-value="${m.provider}/${m.id}"
                        aria-selected=${selected ? "true" : "false"}
                        @click=${() => {
                          ctx.onSelectModel(m.provider, m.id);
                          ctx.onToggleMenu("none");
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

  if (ctx.openMenu === "effort") {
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
                    ctx.onSelectThinking(lvl.id);
                    ctx.onToggleMenu("none");
                  }}
                >
                  ${renderEffortBars(lvl.bars)}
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

  if (ctx.openMenu === "snippets") {
    return html`
      <div class="popover snippet-popover" role="dialog" aria-label=${msg("Prompt snippets")}>
        <div class="pop-section">
          <div class="pop-label">${msg("Prompt snippets")}</div>
          <div class="choice-list snippet-list">
            ${ctx.snippets.map(
              (s) => html`
                <div class="snippet-row">
                  <button
                    type="button"
                    class="choice-opt snippet-opt"
                    @click=${() => {
                      ctx.onSelectSnippet(s);
                      ctx.onToggleMenu("none");
                    }}
                  >
                    <span class="choice-text">
                      <span class="choice-title">${s.title}</span>
                      <span class="choice-desc">${s.content}</span>
                    </span>
                  </button>
                  ${
                    !s.builtIn
                      ? html`<button
                          type="button"
                          class="snippet-del"
                          aria-label=${msg(str`Delete snippet: ${s.title}`)}
                          @click=${() => ctx.onDeleteSnippet(s.id)}
                        >
                          ×
                        </button>`
                      : ""
                  }
                </div>
              `,
            )}
          </div>
          <form
            class="snippet-add"
            @submit=${(e: Event) => {
              e.preventDefault();
              ctx.onAddSnippet();
            }}
          >
            <input
              type="text"
              placeholder=${msg("Snippet title")}
              aria-label=${msg("Snippet title")}
              .value=${ctx.snippetTitle}
              @input=${(e: Event) => ctx.onSnippetTitleChange((e.target as HTMLInputElement).value)}
            />
            <input
              type="text"
              placeholder=${msg("Prompt text…")}
              aria-label=${msg("Snippet prompt")}
              .value=${ctx.snippetContent}
              @input=${(e: Event) => ctx.onSnippetContentChange((e.target as HTMLInputElement).value)}
            />
            <button
              type="submit"
              class="btn-secondary"
              ?disabled=${!ctx.snippetTitle.trim() || !ctx.snippetContent.trim()}
            >
              ${msg("Add")}
            </button>
          </form>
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
                  ctx.onSelectPermissionMode(mode.id);
                  ctx.onToggleMenu("none");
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

/** Renders fork menu, mentions, slash palette, and the chat composer toolbar. */
export function renderChatComposer(ctx: ChatComposerRenderCtx): TemplateResult {
  const modelLabel = ctx.session?.model_name || ctx.session?.model_id || msg("Default model");

  return html`
    ${
      ctx.showForkMenu
        ? html`
            <div class="popover">
              <div class="pop-label">${msg("Fork conversation from message")}</div>
              ${
                ctx.forkCandidates.length === 0
                  ? html`<div class="muted">${msg("No messages to fork")}</div>`
                  : ctx.forkCandidates.map(
                      (f) => html`
                        <button class="fork-item" @click=${() => ctx.onFork(f.entryId)}>
                          ${f.text}
                        </button>
                      `,
                    )
              }
            </div>
          `
        : ""
    }
    ${renderComposerPopover(ctx)}
    ${
      ctx.mentionActive
        ? html`
            <div class="mentions mention-pop" role="listbox" aria-label=${msg("File mentions")}>
              ${
                ctx.mentionFiles.length > 0
                  ? ctx.mentionFiles.map(
                      (f, idx) =>
                        html`<button
                          type="button"
                          class="mention-item ${idx === ctx.mentionIndex ? "active" : ""}"
                          @mouseenter=${() => ctx.onMentionHover(idx)}
                          @click=${() => ctx.onMentionSelect(f)}
                        >
                          @${f}
                        </button>`,
                    )
                  : html`<span class="mention-empty">${msg("No matching files")}</span>`
              }
            </div>
          `
        : ""
    }
    ${
      ctx.hashActive
        ? html`
            <div
              class="mentions mention-pop hash-pop"
              role="listbox"
              aria-label=${msg("Snippet suggestions")}
            >
              ${
                ctx.hashSnippets.length > 0
                  ? ctx.hashSnippets.map(
                      (s, idx) =>
                        html`<button
                          type="button"
                          class="mention-item ${idx === ctx.hashIndex ? "active" : ""}"
                          @mouseenter=${() => ctx.onHashHover(idx)}
                          @mousedown=${(e: MouseEvent) => {
                            e.preventDefault();
                            ctx.onHashSelect(s);
                          }}
                        >
                          #${s.title}
                        </button>`,
                    )
                  : html`<span class="mention-empty">${msg("No matching snippets")}</span>`
              }
            </div>
          `
        : ""
    }
    ${
      ctx.pendingSnippet && ctx.pendingSnippetVars.length > 0
        ? html`
            <form
              class="snippet-var-card"
              @submit=${(e: Event) => {
                e.preventDefault();
                ctx.onApplyPendingSnippet();
              }}
            >
              <div class="snippet-var-head">
                <span>${msg(str`Fill variables: ${ctx.pendingSnippet.title}`)}</span>
                <button
                  type="button"
                  class="snippet-var-close"
                  aria-label=${msg("Cancel")}
                  @click=${() => ctx.onCancelPendingSnippet()}
                >
                  ×
                </button>
              </div>
              <div class="snippet-var-fields">
                ${ctx.pendingSnippetVars.map(
                  (name) => html`
                    <label class="snippet-var-field">
                      <span>${name}</span>
                      <input
                        type="text"
                        .value=${ctx.pendingSnippetValues[name] ?? ""}
                        placeholder=${name}
                        @input=${(e: Event) =>
                          ctx.onPendingSnippetVarChange(name, (e.target as HTMLInputElement).value)}
                      />
                    </label>
                  `,
                )}
              </div>
              <div class="snippet-var-actions">
                <button type="submit" class="btn-primary">${msg("Insert snippet")}</button>
                <button type="button" @click=${() => ctx.onCancelPendingSnippet()}>
                  ${msg("Cancel")}
                </button>
              </div>
            </form>
          `
        : ""
    }

    <div class="composer">
      ${renderSlashMenu(ctx)}
      ${
        ctx.queuedMessages.length > 0
          ? html`
              <div class="queue-bar" role="status" aria-label=${msg("Queued messages")}>
                <span class="queue-label">${msg(str`Queued (${ctx.queuedMessages.length})`)}</span>
                <div class="queue-chips">
                  ${ctx.queuedMessages.map(
                    (q, i) => html`
                      <span class="queue-chip">
                        <span class="queue-text">${q}</span>
                        ${
                          i > 0
                            ? html`<button
                                type="button"
                                aria-label=${msg("Move queued message up")}
                                title=${msg("Move up")}
                                @click=${() => ctx.onMoveQueued(i, -1)}
                              >
                                ↑
                              </button>`
                            : ""
                        }
                        ${
                          i < ctx.queuedMessages.length - 1
                            ? html`<button
                                type="button"
                                aria-label=${msg("Move queued message down")}
                                title=${msg("Move down")}
                                @click=${() => ctx.onMoveQueued(i, 1)}
                              >
                                ↓
                              </button>`
                            : ""
                        }
                        <button
                          type="button"
                          aria-label=${msg("Edit queued message")}
                          title=${msg("Edit")}
                          @click=${() => ctx.onEditQueued(i)}
                        >
                          ✎
                        </button>
                        ${
                          ctx.working
                            ? html`<button
                                type="button"
                                aria-label=${msg("Promote queued message to steer")}
                                title=${msg("Send now (Steer)")}
                                @click=${() => ctx.onSteerQueued(i)}
                              >
                                ⚡
                              </button>`
                            : ""
                        }
                        <button
                          type="button"
                          aria-label=${msg("Remove queued message")}
                          @click=${() => ctx.onRemoveQueued(i)}
                        >
                          ×
                        </button>
                      </span>
                    `,
                  )}
                </div>
              </div>
            `
          : ""
      }
      <div
        class="composer-box ${ctx.draft.trimStart().startsWith("!") ? "shell-mode" : ""} ${ctx.draggingFiles ? "dragging" : ""} ${ctx.expandedComposer ? "expanded" : ""}"
        @dragover=${(e: DragEvent) => {
          if (e.dataTransfer?.types.includes("Files")) {
            e.preventDefault();
            ctx.onSetDraggingFiles(true);
          }
        }}
        @dragleave=${() => ctx.onSetDraggingFiles(false)}
        @drop=${(e: DragEvent) => {
          e.preventDefault();
          ctx.onSetDraggingFiles(false);
          if (e.dataTransfer?.files?.length) {
            ctx.onFiles(e.dataTransfer.files);
          }
        }}
      >
        ${
          ctx.draft.trimStart().startsWith("!")
            ? html`<div class="shell-banner">
                <span class="shell-icon">${terminalIcon(12)}</span>
                <span>${msg("Shell mode · runs directly without LLM")}</span>
              </div>`
            : ""
        }
        ${
          ctx.cardRefs.length > 0
            ? html`
                <div class="att-row card-ref-row">
                  ${ctx.cardRefs.map(
                    (c) => html`
                      <span class="att-chip card-ref-chip">
                        <span>${c.title}</span>
                        <button
                          type="button"
                          aria-label=${msg(str`Remove card reference ${c.title}`)}
                          @click=${() => ctx.onRemoveCardRef(c.id)}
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
        ${
          ctx.attachments.length > 0
            ? html`
                <div class="att-row">
                  ${ctx.attachments.map(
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
                          @click=${() => ctx.onRemoveAttachment(i)}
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
          .value=${ctx.draft}
          placeholder=${
            ctx.closed
              ? msg("Session closed.")
              : ctx.exited
                ? msg("Send a message to resume this session…")
                : msg("Ask anything… (/command, !shell, @file)")
          }
          ?disabled=${ctx.closed}
          rows="1"
          @input=${ctx.onInput}
          @keydown=${ctx.onKeyDown}
          @paste=${ctx.onPaste}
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
                ?disabled=${ctx.closed}
                @change=${(e: Event) => {
                  const input = e.target as HTMLInputElement;
                  if (input.files) ctx.onFiles(input.files);
                  input.value = "";
                }}
              />
            </label>
            <button
              type="button"
              class="pill-btn model-btn ${ctx.openMenu === "model" ? "active" : ""}"
              ?disabled=${ctx.exited}
              @click=${() => ctx.onToggleMenu("model")}
            >
              <span class="model-name">${modelLabel}</span>
              <span class="model-chev">${chevronIcon(11, ctx.openMenu !== "model")}</span>
            </button>
            <button
              type="button"
              class="pill-btn effort-btn ${ctx.openMenu === "effort" ? "active" : ""}"
              data-tooltip=${msg("Adjust the model's reasoning effort level.")}
              aria-label=${msg("Thinking effort")}
              ?disabled=${ctx.exited}
              @click=${() => ctx.onToggleMenu("effort")}
            >
              ${renderEffortBars(
                THINKING_LEVELS.find((l) => l.id === (ctx.session?.thinking_level || "medium"))
                  ?.bars ?? 2,
              )}
              <span>
                ${
                  THINKING_LEVELS.find((l) => l.id === (ctx.session?.thinking_level || "medium"))
                    ?.short ?? "Med"
                }
              </span>
            </button>
            <button
              type="button"
              class="pill-btn perm-btn perm-mode-${ctx.session?.permission_mode || "auto"} ${ctx.openMenu === "permission" ? "active" : ""}"
              data-tooltip=${msg("Choose how tool and shell execution permissions are approved.")}
              aria-label=${msg("Permission mode")}
              ?disabled=${ctx.exited}
              @click=${() => ctx.onToggleMenu("permission")}
            >
              ${shieldIcon(12)}
              <span>
                ${
                  PERMISSION_MODES.find((p) => p.id === (ctx.session?.permission_mode || "auto"))
                    ?.label ?? msg("Auto")
                }
              </span>
            </button>
            <button
              type="button"
              class="pill-btn snippet-btn ${ctx.openMenu === "snippets" ? "active" : ""}"
              aria-label=${msg("Prompt snippets")}
              data-tooltip=${msg("Insert or manage reusable prompt snippets.")}
              ?disabled=${ctx.closed}
              @click=${() => ctx.onToggleMenu("snippets")}
            >
              <span>${msg("Snippets")}</span>
            </button>
            <button
              type="button"
              class="pill-btn expand-btn ${ctx.expandedComposer ? "active" : ""}"
              aria-label=${ctx.expandedComposer ? msg("Shrink input") : msg("Expand input")}
              aria-pressed=${ctx.expandedComposer ? "true" : "false"}
              data-tooltip=${ctx.expandedComposer ? msg("Shrink message editor") : msg("Expand message editor")}
              @click=${() => ctx.onToggleExpandComposer()}
            >
              <span>${ctx.expandedComposer ? "⤡" : "⤢"}</span>
            </button>
            ${
              ctx.session?.usage
                ? html`<metamong-usage-ring .usage=${ctx.session.usage}></metamong-usage-ring>`
                : ""
            }
          </div>
          <div class="toolbar-right">
            ${
              ctx.working
                ? html`
                    <button
                      type="button"
                      class="btn-secondary queue-btn"
                      ?disabled=${!ctx.draft.trim() && ctx.attachments.length === 0 && ctx.cardRefs.length === 0}
                      data-tooltip=${msg("Send automatically after the current response finishes.")}
                      @click=${() => ctx.onSend("queue")}
                    >
                      ${msg("Queue")}
                    </button>
                    <button
                      type="button"
                      class="btn-secondary"
                      ?disabled=${!ctx.draft.trim()}
                      @click=${() => ctx.onSend("steer")}
                    >
                      ${msg("Steer")}
                    </button>
                    <button
                      type="button"
                      class="btn-danger stop-btn"
                      aria-label=${msg("Stop")}
                      data-tooltip=${msg("Stop the current response.")}
                      @click=${() => ctx.onStop()}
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
                      ?disabled=${ctx.closed || ctx.sending || (!ctx.draft.trim() && ctx.attachments.length === 0 && ctx.cardRefs.length === 0)}
                      @click=${() => ctx.onSend("send")}
                    >
                      ${arrowUpIcon(14)}
                    </button>
                  `
            }
          </div>
        </div>
      </div>
    </div>
  `;
}
