import { msg } from "@lit/localize";
import { LitElement, css, html, type PropertyValues } from "lit";
import { HeightResizerController, heightResizerStyles } from "../components/height-resizer";
import { renderMarkdown } from "../chat/chat-markdown";

export interface TocHeading {
  level: number;
  text: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/** Extracts level 1–3 ATX headings from markdown outside fenced code blocks. */
export function extractHeadings(src: string): TocHeading[] {
  const headings: TocHeading[] = [];
  let inFence = false;
  for (const line of src.split("\n")) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = /^(#{1,3})\s+(.+?)\s*#*$/.exec(line);
    if (m) {
      headings.push({ level: m[1].length, text: m[2].trim() });
    }
  }
  return headings;
}

/** Formatted Markdown report viewer with TOC and copy support for kind "markdown" cards. */
export class MetamongMarkdownCard extends LitElement {
  static override properties = {
    payload: { attribute: false },
    showToc: { state: true },
    copied: { state: true },
    copiedKey: { state: true },
    expanded: { state: true },
  };

  declare payload: unknown;
  declare private showToc: boolean;
  declare private copied: boolean;
  declare private copiedKey: string;
  declare private expanded: boolean;

  private content = "";
  private valid = false;
  private headings: TocHeading[] = [];
  private copyTimer: number | undefined;
  private resizer = new HeightResizerController(this, {
    measure: () => this.shadowRoot?.querySelector(".md-layout")?.clientHeight ?? 360,
  });

  constructor() {
    super();
    this.showToc = false;
    this.copied = false;
    this.copiedKey = "";
    this.expanded = false;
  }

  static override styles = [
    heightResizerStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        border: 1px solid var(--mm-border, #2a303b);
        border-radius: 8px;
        background: var(--mm-bg, #0d1016);
        overflow: hidden;
        font-size: 13px;
      }
      :host(.expanded) {
        position: fixed;
        inset: 16px;
        z-index: 9999;
        border-radius: 12px;
        box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
      }
      .md-toolbar {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        background: var(--mm-panel, #131720);
        border-bottom: 1px solid var(--mm-border, #2a303b);
      }
      .md-spacer {
        flex: 1 1 auto;
      }
      .md-btn {
        padding: 4px 8px;
        border-radius: 6px;
        border: 1px solid var(--mm-border, #2a303b);
        background: transparent;
        color: var(--mm-text, #e8eaed);
        font-size: 11px;
        cursor: pointer;
      }
      .md-btn.active {
        background: rgba(96, 165, 250, 0.2);
        border-color: var(--mm-accent, #60a5fa);
      }
      .md-btn:hover {
        background: rgba(255, 255, 255, 0.08);
      }
      .md-layout {
        display: flex;
        min-height: 0;
        max-height: 460px;
        overflow: hidden;
      }
      :host(.expanded) .md-layout {
        max-height: none;
        flex: 1 1 auto;
      }
      .md-toc {
        flex: 0 0 180px;
        padding: 10px;
        border-right: 1px solid var(--mm-border, #2a303b);
        background: var(--mm-panel, #131720);
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .md-toc-title {
        font-size: 11px;
        font-weight: 600;
        color: var(--mm-muted, #9aa0a6);
        margin-bottom: 4px;
      }
      .md-toc-item {
        border: 0;
        background: transparent;
        color: var(--mm-text, #e8eaed);
        text-align: left;
        font-size: 11.5px;
        padding: 3px 4px;
        border-radius: 4px;
        cursor: pointer;
        overflow-wrap: anywhere;
      }
      .md-toc-item:hover {
        background: rgba(255, 255, 255, 0.08);
      }
      .md-toc-item[data-level="2"] {
        padding-left: 12px;
        color: var(--mm-muted, #9aa0a6);
      }
      .md-toc-item[data-level="3"] {
        padding-left: 22px;
        color: var(--mm-muted, #9aa0a6);
        font-size: 11px;
      }
      .md-body {
        flex: 1 1 auto;
        padding: 14px 16px;
        overflow-y: auto;
        color: var(--mm-text, #e8eaed);
        line-height: 1.55;
      }
      .md-body .md-h1 {
        font-size: 18px;
        margin: 0 0 10px;
      }
      .md-body .md-h2 {
        font-size: 15px;
        margin: 14px 0 8px;
      }
      .md-body .md-h3 {
        font-size: 13.5px;
        margin: 12px 0 6px;
      }
      .md-body .md-p {
        margin: 0 0 10px;
      }
      .md-body .md-table-wrap {
        overflow-x: auto;
        margin: 10px 0;
      }
      .md-body table.md-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 12px;
      }
      .md-body table.md-table th,
      .md-body table.md-table td {
        padding: 6px 8px;
        border: 1px solid var(--mm-border, #2a303b);
      }
      .md-body table.md-table th {
        background: var(--mm-panel, #131720);
      }
      .md-body .md-quote {
        margin: 8px 0;
        padding: 4px 12px;
        border-left: 3px solid var(--mm-accent, #60a5fa);
        color: var(--mm-muted, #9aa0a6);
      }
      .md-body .code-block {
        margin: 10px 0;
        border: 1px solid var(--mm-border, #2a303b);
        border-radius: 6px;
        overflow: hidden;
      }
      .md-body .code-head {
        display: flex;
        justify-content: space-between;
        padding: 4px 8px;
        background: var(--mm-panel, #131720);
        font-size: 11px;
      }
      .md-body pre {
        margin: 0;
        padding: 10px;
        overflow-x: auto;
      }
      .md-empty {
        margin: 0;
        padding: 20px 12px;
        text-align: center;
        color: var(--mm-muted, #9aa0a6);
        font-size: 12px;
      }
    `,
  ];

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.expanded) {
      this.expanded = false;
    }
  };

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("keydown", this.onKeyDown);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.onKeyDown);
    if (this.copyTimer !== undefined) {
      window.clearTimeout(this.copyTimer);
    }
  }

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("payload")) {
      if (isRecord(this.payload) && typeof this.payload.content === "string") {
        this.content = this.payload.content;
        this.valid = true;
        this.headings = extractHeadings(this.content);
        this.showToc =
          typeof this.payload.showToc === "boolean"
            ? this.payload.showToc
            : this.headings.length >= 2;
      } else {
        this.content = "";
        this.valid = false;
        this.headings = [];
        this.showToc = false;
      }
    }
    if (changed.has("expanded")) {
      this.classList.toggle("expanded", this.expanded);
    }
  }

  private scrollToHeading(text: string): void {
    const body = this.shadowRoot?.querySelector(".md-body");
    if (!body) return;
    const target = Array.from(body.querySelectorAll("h1, h2, h3, h4")).find(
      (el) => el.textContent?.trim() === text,
    );
    target?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }

  private async copyMarkdown(): Promise<void> {
    try {
      await navigator.clipboard?.writeText(this.content);
      this.copied = true;
      if (this.copyTimer !== undefined) window.clearTimeout(this.copyTimer);
      this.copyTimer = window.setTimeout(() => {
        this.copied = false;
      }, 1500);
    } catch {
      // Clipboard unavailable.
    }
  }

  override render() {
    if (!this.valid) {
      return html`<p class="md-empty">${msg("Invalid markdown payload.")}</p>`;
    }

    return html`
      <div class="md-toolbar">
        ${
          this.headings.length > 0
            ? html`<button
                type="button"
                class="md-btn ${this.showToc ? "active" : ""}"
                @click=${() => {
                  this.showToc = !this.showToc;
                }}
              >
                ${msg("Contents")}
              </button>`
            : null
        }
        <span class="md-spacer"></span>
        <button type="button" class="md-btn" data-action="copy-md" @click=${this.copyMarkdown}>
          ${this.copied ? msg("Copied") : msg("Copy Markdown")}
        </button>
        <button
          type="button"
          class="md-btn"
          data-action="expand"
          @click=${() => {
            this.expanded = !this.expanded;
          }}
        >
          ${this.expanded ? msg("Collapse") : msg("Expand")}
        </button>
      </div>
      <div class="md-layout" style=${this.resizer.bodyStyle(this.expanded)}>
        ${
          this.showToc && this.headings.length > 0
            ? html`
                <nav class="md-toc" aria-label=${msg("Table of contents")}>
                  <div class="md-toc-title">${msg("Contents")}</div>
                  ${this.headings.map(
                    (h) => html`
                      <button
                        type="button"
                        class="md-toc-item"
                        data-level=${h.level}
                        @click=${() => this.scrollToHeading(h.text)}
                      >
                        ${h.text}
                      </button>
                    `,
                  )}
                </nav>
              `
            : null
        }
        <article class="md-body">
          ${renderMarkdown(this.content, "md-card", {
            copiedKey: this.copiedKey,
            onCopyCode: (key, code) => {
              void navigator.clipboard?.writeText(code);
              this.copiedKey = key;
            },
          })}
        </article>
      </div>
      ${this.resizer.render(this.expanded)}
    `;
  }
}

customElements.define("metamong-markdown-card", MetamongMarkdownCard);
