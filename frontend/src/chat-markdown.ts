import { html, nothing, type TemplateResult } from "lit";
import { highlightCode } from "./chat-code";
import { checkIcon, copyIcon } from "./icons";

export interface MarkdownCallbacks {
  copiedKey?: string;
  onCopyCode?: (key: string, code: string) => void;
  onOpenURL?: (url: string) => void;
}

type InlineToken = string | TemplateResult;

function isSafeURL(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/** Parses inline code, bold, italic, and safe http(s) links into Lit nodes. */
export function renderInline(text: string, cb?: MarkdownCallbacks): InlineToken[] {
  const out: InlineToken[] = [];
  const pattern =
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|(?:^|\s)_[^_\n]+_(?=\s|$|[.,!?])|\[([^\]\n]+)\]\(([^)\s]+)\))/g;
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = pattern.exec(text)) !== null) {
    if (m.index > last) {
      out.push(text.slice(last, m.index));
    }
    const token = m[0];
    if (token.startsWith("`")) {
      out.push(html`<code class="inline-code">${token.slice(1, -1)}</code>`);
    } else if (token.startsWith("**")) {
      out.push(html`<strong>${token.slice(2, -2)}</strong>`);
    } else if (token.startsWith("*")) {
      out.push(html`<em>${token.slice(1, -1)}</em>`);
    } else if (token.trimStart().startsWith("_") && token.endsWith("_")) {
      const lead = token.slice(0, token.indexOf("_"));
      if (lead) out.push(lead);
      out.push(html`<em>${token.slice(lead.length + 1, -1)}</em>`);
    } else if (m[2] && m[3] && isSafeURL(m[3])) {
      const href = m[3];
      const label = m[2];
      out.push(
        html`<a
          class="md-link"
          href=${href}
          @click=${(e: Event) => {
            e.preventDefault();
            cb?.onOpenURL?.(href);
          }}
          >${label}</a
        >`,
      );
    } else {
      out.push(token);
    }
    last = pattern.lastIndex;
  }
  if (last < text.length) {
    out.push(text.slice(last));
  }
  return out;
}

interface TextSegment {
  kind: "text";
  body: string;
}
interface CodeSegment {
  kind: "code";
  lang: string;
  code: string;
}
type Segment = TextSegment | CodeSegment;

function stripLeadingIndent(line: string, count: number): string {
  let start = 0;
  while (start < count && start < line.length && (line[start] === " " || line[start] === "\t")) {
    start++;
  }
  return start === 0 ? line : line.slice(start);
}

function splitFences(src: string): Segment[] {
  const segments: Segment[] = [];
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  let inCode = false;
  let lang = "";
  let fenceChar = "";
  let fenceLen = 0;
  let fenceIndent = 0;
  let buf: string[] = [];

  const flushText = () => {
    if (buf.length > 0) {
      segments.push({ kind: "text", body: buf.join("\n") });
      buf = [];
    }
  };
  const flushCode = () => {
    segments.push({ kind: "code", lang, code: buf.join("\n") });
    buf = [];
    lang = "";
  };

  for (const line of lines) {
    if (!inCode) {
      const open = /^([ \t]*)(`{3,}|~{3,})(.*)$/.exec(line);
      if (open) {
        const [, indentStr, marker, info] = open;
        if (!(marker[0] === "`" && info.includes("`"))) {
          flushText();
          inCode = true;
          fenceChar = marker[0];
          fenceLen = marker.length;
          fenceIndent = indentStr.length;
          lang = info.trim().split(/\s+/)[0] ?? "";
          continue;
        }
      }
      buf.push(line);
      continue;
    }

    const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line);
    if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
      flushCode();
      inCode = false;
      fenceChar = "";
      fenceLen = 0;
      fenceIndent = 0;
      continue;
    }
    buf.push(fenceIndent > 0 ? stripLeadingIndent(line, fenceIndent) : line);
  }
  if (inCode) {
    flushCode();
  } else {
    flushText();
  }
  return segments;
}

function splitTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableCells(line);
  return cells.length > 0 && cells.every((c) => /^:?-{1,}:?$/.test(c));
}

function tableAlignments(sepLine: string): Array<"left" | "center" | "right"> {
  return splitTableCells(sepLine).map((c) => {
    const left = c.startsWith(":");
    const right = c.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    return "left";
  });
}

function isTableStart(lines: string[], idx: number): boolean {
  return (
    idx + 1 < lines.length &&
    lines[idx].includes("|") &&
    lines[idx + 1].includes("|") &&
    isTableSeparator(lines[idx + 1])
  );
}

function renderTextBlocks(body: string, cb?: MarkdownCallbacks): TemplateResult[] {
  const blocks: TemplateResult[] = [];
  const lines = body.split("\n");
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const content = renderInline(heading[2], cb);
      if (level === 1) blocks.push(html`<h1 class="md-h1">${content}</h1>`);
      else if (level === 2) blocks.push(html`<h2 class="md-h2">${content}</h2>`);
      else blocks.push(html`<h3 class="md-h3">${content}</h3>`);
      i++;
      continue;
    }

    if (isTableStart(lines, i)) {
      const headers = splitTableCells(lines[i]);
      const aligns = tableAlignments(lines[i + 1]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) {
        rows.push(splitTableCells(lines[i]));
        i++;
      }
      blocks.push(
        html`<div class="md-table-wrap">
          <table class="md-table">
            <thead>
              <tr>
                ${headers.map(
                  (h, ci) =>
                    html`<th style=${aligns[ci] ? `text-align:${aligns[ci]}` : ""}>
                      ${renderInline(h, cb)}
                    </th>`,
                )}
              </tr>
            </thead>
            <tbody>
              ${rows.map(
                (row) => html`
                  <tr>
                    ${headers.map(
                      (_, ci) =>
                        html`<td style=${aligns[ci] ? `text-align:${aligns[ci]}` : ""}>
                          ${renderInline(row[ci] ?? "", cb)}
                        </td>`,
                    )}
                  </tr>
                `,
              )}
            </tbody>
          </table>
        </div>`,
      );
      continue;
    }

    if (/^>\s?/.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      blocks.push(
        html`<blockquote class="md-quote">${renderInline(qLines.join("\n"), cb)}</blockquote>`,
      );
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ""));
        i++;
      }
      blocks.push(
        html`<ul class="md-list">
          ${items.map((item) => html`<li>${renderInline(item, cb)}</li>`)}
        </ul>`,
      );
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      blocks.push(
        html`<ol class="md-list">
          ${items.map((item) => html`<li>${renderInline(item, cb)}</li>`)}
        </ol>`,
      );
      continue;
    }

    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !isTableStart(lines, i) &&
      !/^(#{1,3})\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    blocks.push(html`<p class="md-p">${renderInline(para.join("\n"), cb)}</p>`);
  }

  return blocks;
}

/** Renders assistant markdown safely into Lit templates without innerHTML. */
export function renderMarkdown(
  src: string,
  keyPrefix: string,
  cb?: MarkdownCallbacks,
): TemplateResult {
  const segments = splitFences(src);
  return html`${segments.map((seg, idx) => {
    if (seg.kind === "text") {
      return renderTextBlocks(seg.body, cb);
    }
    const copyKey = `${keyPrefix}-code-${idx}`;
    const isCopied = cb?.copiedKey === copyKey;
    return html`
      <div class="md-code-block">
        <div class="md-code-head">
          <span class="md-code-lang">${seg.lang || "text"}</span>
          ${
            cb?.onCopyCode
              ? html`<button
                  type="button"
                  class="md-copy-btn"
                  aria-label="Copy code"
                  @click=${() => cb.onCopyCode?.(copyKey, seg.code)}
                >
                  ${isCopied ? checkIcon(12) : copyIcon(12)}
                  <span>${isCopied ? "Copied" : "Copy"}</span>
                </button>`
              : nothing
          }
        </div>
        <pre class="md-pre"><code>${highlightCode(seg.lang, seg.code)}</code></pre>
      </div>
    `;
  })}`;
}
