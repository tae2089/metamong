import { msg, str } from "@lit/localize";
import { html, type TemplateResult } from "lit";
import {
  arrowUpIcon,
  checkIcon,
  copyIcon,
  forkIcon,
  globeIcon,
  pencilIcon,
  rewindIcon,
  screenIcon,
  searchIcon,
  sparkleIcon,
  terminalIcon,
  wrenchIcon,
} from "../lib/icons";
import type { ChatMessage, ToolCallItem } from "../lib/wails";
import { formatDuration, formatTimestamp } from "./chat-commands";
import { renderMarkdown } from "./chat-markdown";

export interface ChatMessageRenderCtx {
  messages: ChatMessage[];
  copiedKey: string;
  liveElapsedSec: number;
  bookmarkedIds: Set<string>;
  onCopy: (key: string, text: string) => void;
  onOpenURL: (url: string) => void;
  onForkMessage: (userText?: string) => void;
  onToggleBookmark: (id: string) => void;
  onScrollTop: () => void;
}

function toolIcon(name: string) {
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

function renderToolCall(t: ToolCallItem): TemplateResult {
  return html`
    <details class="tool ${t.is_error ? "tool-err" : ""}">
      <summary>
        <span class="tool-icon ${t.running ? "running" : ""}">${toolIcon(t.name)}</span>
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

export function formatWorkLabel(m: ChatMessage, liveElapsedSec: number): string {
  const tools = m.tools ?? [];
  const running = m.streaming || tools.some((t) => t.running);
  if (running) {
    return liveElapsedSec > 0
      ? `${msg("Working…")} ${formatDuration(liveElapsedSec * 1000)}`
      : msg("Working…");
  }
  const toolMs = tools.reduce((acc, t) => acc + (t.duration_ms ?? 0), 0);
  const totalMs = m.duration_ms && m.duration_ms > 0 ? m.duration_ms : toolMs;
  if (totalMs > 0) {
    return `${formatDuration(totalMs)} ${msg("work completed")}`;
  }
  if (tools.length > 0) {
    return msg(str`${tools.length} steps completed`);
  }
  return msg("Thinking completed");
}

function renderWorkSummary(m: ChatMessage, liveElapsedSec: number): TemplateResult | "" {
  const tools = m.tools ?? [];
  const hasTools = tools.length > 0;
  const hasThinking = Boolean(m.thinking);
  const hasDuration = Boolean(m.duration_ms && m.duration_ms > 0);
  if (!hasTools && !hasThinking) {
    if (!hasDuration) return "";
    return html`<div class="work-summary-static">${formatWorkLabel(m, liveElapsedSec)}</div>`;
  }
  const allDone = !m.streaming && tools.every((t) => !t.running);

  return html`
    <details class="work-summary">
      <summary class="work-toggle">
        <span>${formatWorkLabel(m, liveElapsedSec)}</span>
        <span class="work-chev" aria-hidden="true">›</span>
      </summary>
      <div class="work-details">
        ${
          hasTools
            ? html`
                <div class="work-group-head">
                  <span class="tool-icon">${terminalIcon(13)}</span>
                  <span>${msg(str`${tools.length} commands ran`)}</span>
                  ${allDone ? html`<span class="work-check">${checkIcon(12)}</span>` : ""}
                </div>
                <div class="tools">${tools.map((t) => renderToolCall(t))}</div>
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

/** Renders a single user or assistant chat message with work timeline and action footer. */
export function renderChatMessage(
  m: ChatMessage,
  idx: number,
  ctx: ChatMessageRenderCtx,
): TemplateResult {
  if (m.compacted) {
    return html`<div class="compact-divider">${msg("Conversation compacted")}</div>`;
  }
  const copyKey = `msg-${m.id}`;
  const isCopied = ctx.copiedKey === copyKey;
  const isBookmarked = ctx.bookmarkedIds.has(m.id);
  const isAssistant = m.role === "assistant";
  const timeLabel = formatTimestamp(m.timestamp);

  return html`
    <article
      class="msg msg-${m.role} ${m.is_error ? "msg-err" : ""} ${isBookmarked ? "bookmarked" : ""}"
      data-msg-id=${m.id}
    >
      ${isAssistant ? renderWorkSummary(m, ctx.liveElapsedSec) : ""}
      ${
        m.text
          ? isAssistant
            ? html`<div class="msg-md">
                ${renderMarkdown(m.text, m.id, {
                  copiedKey: ctx.copiedKey,
                  onCopyCode: (k, code) => ctx.onCopy(k, code),
                  onOpenURL: (url) => ctx.onOpenURL(url),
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
                @click=${() => ctx.onCopy(copyKey, m.text)}
              >
                ${isCopied ? checkIcon(13) : copyIcon(13)}
              </button>
              ${timeLabel ? html`<span class="msg-time">${timeLabel}</span>` : ""}
              <button
                type="button"
                class="msg-icon-btn bookmark-btn ${isBookmarked ? "active" : ""}"
                aria-label=${isBookmarked ? msg("Remove bookmark") : msg("Bookmark message")}
                aria-pressed=${isBookmarked ? "true" : "false"}
                data-tooltip=${isBookmarked ? msg("Remove bookmark") : msg("Bookmark message")}
                @click=${() => ctx.onToggleBookmark(m.id)}
              >
                ${isBookmarked ? "★" : "☆"}
              </button>
              <button
                type="button"
                class="msg-icon-btn"
                aria-label=${msg("Rewind to this message")}
                data-tooltip=${msg("Rewind to this message. Restores the conversation to this point.")}
                @click=${() => ctx.onForkMessage(m.text)}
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
                @click=${() => ctx.onCopy(copyKey, m.text)}
              >
                ${isCopied ? checkIcon(13) : copyIcon(13)}
              </button>
              <button
                type="button"
                class="msg-icon-btn"
                aria-label=${msg("Fork conversation")}
                data-tooltip=${msg("Fork from this response. The new chat includes the full response through the end of this turn.")}
                @click=${() => {
                  let prevUserText: string | undefined;
                  for (let j = idx - 1; j >= 0; j--) {
                    if (ctx.messages[j]?.role === "user" && ctx.messages[j]?.text) {
                      prevUserText = ctx.messages[j].text;
                      break;
                    }
                  }
                  ctx.onForkMessage(prevUserText);
                }}
              >
                ${forkIcon(13)}
              </button>
              <button
                type="button"
                class="msg-icon-btn bookmark-btn ${isBookmarked ? "active" : ""}"
                aria-label=${isBookmarked ? msg("Remove bookmark") : msg("Bookmark response")}
                aria-pressed=${isBookmarked ? "true" : "false"}
                data-tooltip=${isBookmarked ? msg("Remove bookmark") : msg("Bookmark response")}
                @click=${() => ctx.onToggleBookmark(m.id)}
              >
                ${isBookmarked ? "★" : "☆"}
              </button>
              <button
                type="button"
                class="msg-icon-btn"
                aria-label=${msg("Scroll to top")}
                data-tooltip=${msg("Scroll to the top of this conversation.")}
                @click=${() => ctx.onScrollTop()}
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
