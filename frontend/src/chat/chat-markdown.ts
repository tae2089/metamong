import { html, nothing, type TemplateResult } from "lit";
import { marked, type Token, type Tokens } from "marked";
import { highlightCode } from "./chat-code";
import { checkIcon, copyIcon } from "../lib/icons";

export interface MarkdownCallbacks {
  copiedKey?: string;
  onCopyCode?: (key: string, code: string) => void;
  onOpenURL?: (url: string) => void;
}

type RenderNode = string | TemplateResult | typeof nothing;

interface RenderContext {
  keyPrefix: string;
  codeIndex: number;
  cb?: MarkdownCallbacks;
}

const ENTITY_MAP: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

function unescapeMarkedEntities(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|#39);/g, (m) => ENTITY_MAP[m] ?? m);
}

function isSafeURL(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function renderLink(
  href: string,
  label: RenderNode | RenderNode[],
  raw: string,
  cb?: MarkdownCallbacks,
): RenderNode {
  if (!isSafeURL(href)) {
    return raw;
  }
  return html`<a
    class="md-link"
    href=${href}
    @click=${(e: Event) => {
      e.preventDefault();
      cb?.onOpenURL?.(href);
    }}
    >${label}</a
  >`;
}

function renderInlineToken(token: Token, ctx: RenderContext): RenderNode {
  switch (token.type) {
    case "text": {
      const t = token as Tokens.Text;
      if (t.tokens && t.tokens.length > 0) {
        return html`${renderInlineTokens(t.tokens, ctx)}`;
      }
      return unescapeMarkedEntities(t.text);
    }
    case "escape":
      return unescapeMarkedEntities((token as Tokens.Escape).text);
    case "codespan": {
      const code = unescapeMarkedEntities((token as Tokens.Codespan).text);
      return html`<code class="inline-code">${code}</code>`;
    }
    case "strong": {
      const content = renderInlineTokens((token as Tokens.Strong).tokens, ctx);
      return html`<strong>${content}</strong>`;
    }
    case "em": {
      const content = renderInlineTokens((token as Tokens.Em).tokens, ctx);
      return html`<em>${content}</em>`;
    }
    case "del": {
      const content = renderInlineTokens((token as Tokens.Del).tokens, ctx);
      return html`<del class="md-del">${content}</del>`;
    }
    case "checkbox":
      return nothing;
    case "br":
      return html`<br />`;
    case "link": {
      const link = token as Tokens.Link;
      const label =
        link.tokens && link.tokens.length > 0
          ? renderInlineTokens(link.tokens, ctx)
          : unescapeMarkedEntities(link.text);
      return renderLink(link.href, label, link.raw, ctx.cb);
    }
    case "image": {
      const img = token as Tokens.Image;
      return renderLink(img.href, unescapeMarkedEntities(img.text) || img.href, img.raw, ctx.cb);
    }
    case "html":
      return (token as Tokens.HTML).raw;
    default:
      return "raw" in token && typeof token.raw === "string" ? token.raw : "";
  }
}

function renderInlineTokens(tokens: Token[], ctx: RenderContext): RenderNode[] {
  return tokens.map((token) => renderInlineToken(token, ctx));
}

function renderHeading(token: Tokens.Heading, ctx: RenderContext): TemplateResult {
  const content = renderInlineTokens(token.tokens, ctx);
  switch (token.depth) {
    case 1:
      return html`<h1 class="md-h1">${content}</h1>`;
    case 2:
      return html`<h2 class="md-h2">${content}</h2>`;
    case 3:
      return html`<h3 class="md-h3">${content}</h3>`;
    case 4:
      return html`<h4 class="md-h4">${content}</h4>`;
    case 5:
      return html`<h5 class="md-h5">${content}</h5>`;
    default:
      return html`<h6 class="md-h6">${content}</h6>`;
  }
}

function renderCodeBlock(token: Tokens.Code, ctx: RenderContext): TemplateResult {
  ctx.codeIndex += 1;
  const copyKey = `${ctx.keyPrefix}-code-${ctx.codeIndex}`;
  const isCopied = ctx.cb?.copiedKey === copyKey;
  const lang = (token.lang ?? "").trim().split(/\s+/)[0] ?? "";
  return html`
    <div class="md-code-block">
      <div class="md-code-head">
        <span class="md-code-lang">${lang || "text"}</span>
        ${
          ctx.cb?.onCopyCode
            ? html`<button
                type="button"
                class="md-copy-btn"
                aria-label="Copy code"
                @click=${() => ctx.cb?.onCopyCode?.(copyKey, token.text)}
              >
                ${isCopied ? checkIcon(12) : copyIcon(12)}
                <span>${isCopied ? "Copied" : "Copy"}</span>
              </button>`
            : nothing
        }
      </div>
      <pre class="md-pre"><code>${highlightCode(lang, token.text)}</code></pre>
    </div>
  `;
}

function renderTable(token: Tokens.Table, ctx: RenderContext): TemplateResult {
  const aligns = token.align;
  return html`<div class="md-table-wrap">
    <table class="md-table">
      <thead>
        <tr>
          ${token.header.map(
            (cell, ci) =>
              html`<th style=${aligns[ci] ? `text-align:${aligns[ci]}` : ""}>
                ${renderInlineTokens(cell.tokens, ctx)}
              </th>`,
          )}
        </tr>
      </thead>
      <tbody>
        ${token.rows.map(
          (row) => html`
            <tr>
              ${token.header.map((_, ci) => {
                const cell = row[ci];
                return html`<td style=${aligns[ci] ? `text-align:${aligns[ci]}` : ""}>
                  ${cell ? renderInlineTokens(cell.tokens, ctx) : ""}
                </td>`;
              })}
            </tr>
          `,
        )}
      </tbody>
    </table>
  </div>`;
}

function renderListItem(item: Tokens.ListItem, ctx: RenderContext): TemplateResult {
  const body = renderBlockTokens(item.tokens, ctx);
  if (item.task) {
    return html`<li class="md-task-item">
      <input class="md-task-check" type="checkbox" ?checked=${Boolean(item.checked)} disabled />
      <span>${body}</span>
    </li>`;
  }
  return html`<li>${body}</li>`;
}

function renderList(token: Tokens.List, ctx: RenderContext): TemplateResult {
  const items = token.items.map((item) => renderListItem(item, ctx));
  if (token.ordered) {
    const startAttr = typeof token.start === "number" && token.start !== 1 ? token.start : nothing;
    return html`<ol class="md-list" start=${startAttr}>
      ${items}
    </ol>`;
  }
  return html`<ul class="md-list">
    ${items}
  </ul>`;
}

function renderBlockToken(token: Token, ctx: RenderContext): RenderNode {
  switch (token.type) {
    case "space":
    case "checkbox":
      return nothing;
    case "heading":
      return renderHeading(token as Tokens.Heading, ctx);
    case "paragraph": {
      const content = renderInlineTokens((token as Tokens.Paragraph).tokens, ctx);
      return html`<p class="md-p">${content}</p>`;
    }
    case "text": {
      const t = token as Tokens.Text;
      if (t.tokens && t.tokens.length > 0) {
        return html`${renderInlineTokens(t.tokens, ctx)}`;
      }
      return unescapeMarkedEntities(t.text);
    }
    case "code":
      return renderCodeBlock(token as Tokens.Code, ctx);
    case "table":
      return renderTable(token as Tokens.Table, ctx);
    case "blockquote":
      return html`<blockquote class="md-quote">
        ${renderBlockTokens((token as Tokens.Blockquote).tokens, ctx)}
      </blockquote>`;
    case "list":
      return renderList(token as Tokens.List, ctx);
    case "hr":
      return html`<hr class="md-hr" />`;
    case "html":
      return html`<p class="md-p">${(token as Tokens.HTML).raw}</p>`;
    default:
      return "raw" in token && typeof token.raw === "string" && token.raw.trim()
        ? html`<p class="md-p">${token.raw}</p>`
        : nothing;
  }
}

function renderBlockTokens(tokens: Token[], ctx: RenderContext): RenderNode[] {
  return tokens.map((token) => renderBlockToken(token, ctx));
}

/** Parses inline code, emphasis, strikethrough, and safe http(s) links into Lit nodes. */
export function renderInline(text: string, cb?: MarkdownCallbacks): RenderNode[] {
  const tokens = marked.Lexer.lexInline(text, { gfm: true });
  return renderInlineTokens(tokens, { keyPrefix: "inline", codeIndex: 0, cb });
}

/** Renders assistant GFM markdown safely into Lit templates without innerHTML. */
export function renderMarkdown(
  src: string,
  keyPrefix: string,
  cb?: MarkdownCallbacks,
): TemplateResult {
  const tokens = marked.lexer(src, { gfm: true, breaks: false });
  const ctx: RenderContext = { keyPrefix, codeIndex: 0, cb };
  return html`${renderBlockTokens(tokens, ctx)}`;
}
