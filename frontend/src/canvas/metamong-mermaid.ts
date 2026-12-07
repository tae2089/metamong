import { msg } from "@lit/localize";
import { LitElement, css, html, type PropertyValues } from "lit";
import { HeightResizerController, heightResizerStyles } from "../components/height-resizer";

const BLOCKED_TAGS = new Set(["script", "foreignobject", "iframe", "object", "embed"]);

let mermaidInitialized = false;
let renderSeq = 0;

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/** Recursively sanitizes an SVG DOM element in place without innerHTML. */
export function sanitizeSvgElement(root: Element): SVGElement | null {
  if (root.localName.toLowerCase() !== "svg") return null;

  const walk = (el: Element): void => {
    for (const child of Array.from(el.children)) {
      if (BLOCKED_TAGS.has(child.localName.toLowerCase())) {
        child.remove();
        continue;
      }
      walk(child);
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim().toLowerCase();
      if (name.startsWith("on")) {
        el.removeAttribute(attr.name);
      } else if ((name === "href" || name === "xlink:href") && !val.startsWith("#")) {
        el.removeAttribute(attr.name);
      }
    }
  };

  walk(root);
  return root as SVGElement;
}

function extractSvgSize(svg: SVGElement): { width: number; height: number } {
  const vb = svg.getAttribute("viewBox");
  if (vb) {
    const parts = vb
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (
      parts.length === 4 &&
      Number.isFinite(parts[2]) &&
      Number.isFinite(parts[3]) &&
      parts[2] > 0 &&
      parts[3] > 0
    ) {
      return { width: parts[2], height: parts[3] };
    }
  }
  const w = Number.parseFloat(svg.getAttribute("width") ?? "");
  const h = Number.parseFloat(svg.getAttribute("height") ?? "");
  return {
    width: Number.isFinite(w) && w > 0 ? w : 600,
    height: Number.isFinite(h) && h > 0 ? h : 300,
  };
}

/** Interactive Mermaid diagram card for sequence, ERD, state, and flowcharts. */
export class MetamongMermaid extends LitElement {
  static override properties = {
    payload: { attribute: false },
    zoom: { state: true },
    copied: { state: true },
    expanded: { state: true },
    errorText: { state: true },
  };

  declare payload: unknown;
  declare private zoom: number;
  declare private copied: boolean;
  declare private expanded: boolean;
  declare private errorText: string;

  private code = "";
  private caption = "";
  private valid = false;
  private copyTimer: number | undefined;
  private renderToken = 0;
  private baseWidth = 600;
  private baseHeight = 300;
  private resizer = new HeightResizerController(this, {
    initialHeight: 340,
    min: 180,
    measure: () => this.shadowRoot?.querySelector(".mm-mermaid-stage")?.clientHeight ?? 340,
  });

  constructor() {
    super();
    this.zoom = 1;
    this.copied = false;
    this.expanded = false;
    this.errorText = "";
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
        font-size: 12px;
      }
      :host(.expanded) {
        position: fixed;
        inset: 16px;
        z-index: 9999;
        border-radius: 12px;
        box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
      }
      .mmd-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        background: var(--mm-panel, #131720);
        border-bottom: 1px solid var(--mm-border, #2a303b);
      }
      .mmd-caption {
        font-weight: 600;
        color: var(--mm-text, #e8eaed);
      }
      .mmd-spacer {
        flex: 1 1 auto;
      }
      .mmd-zoom {
        color: var(--mm-muted, #9aa0a6);
        font-size: 11px;
        min-width: 36px;
        text-align: center;
        font-variant-numeric: tabular-nums;
      }
      .mmd-btn {
        padding: 4px 8px;
        border-radius: 6px;
        border: 1px solid var(--mm-border, #2a303b);
        background: transparent;
        color: var(--mm-text, #e8eaed);
        font-size: 11px;
        cursor: pointer;
      }
      .mmd-btn:hover {
        background: rgba(255, 255, 255, 0.08);
      }
      .mm-mermaid-stage {
        overflow: auto;
        padding: 14px;
        background: #0e1118;
      }
      :host(.expanded) .mm-mermaid-stage {
        max-height: none;
        flex: 1 1 auto;
      }
      .mmd-inner {
        width: fit-content;
        margin: 0 auto;
      }
      .mmd-inner svg {
        max-width: none;
        display: block;
      }
      .mmd-err,
      .mmd-empty {
        margin: 0;
        padding: 20px 12px;
        text-align: center;
        color: var(--mm-muted, #9aa0a6);
      }
      .mmd-err {
        color: #fca5a5;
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
      if (
        isRecord(this.payload) &&
        typeof this.payload.code === "string" &&
        this.payload.code.trim()
      ) {
        this.code = this.payload.code;
        this.caption = typeof this.payload.caption === "string" ? this.payload.caption : "";
        this.valid = true;
        this.errorText = "";
      } else {
        this.code = "";
        this.caption = "";
        this.valid = false;
        this.errorText = "";
      }
    }
    if (changed.has("expanded")) {
      this.classList.toggle("expanded", this.expanded);
    }
  }

  protected override updated(changed: PropertyValues): void {
    if (changed.has("payload") && this.valid) {
      void this.renderDiagram();
    } else if (changed.has("zoom")) {
      this.applySvgZoom();
    }
  }

  private applySvgZoom(): void {
    const svg = this.shadowRoot?.querySelector(".mmd-inner svg") as SVGElement | null;
    if (!svg) return;
    svg.style.maxWidth = "none";
    svg.style.width = `${Math.round(this.baseWidth * this.zoom)}px`;
    svg.style.height = `${Math.round(this.baseHeight * this.zoom)}px`;
  }

  private async renderDiagram(): Promise<void> {
    const token = ++this.renderToken;
    try {
      const mod = await import("mermaid");
      const mermaid = mod.default;
      if (!mermaidInitialized) {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: "dark",
          flowchart: { htmlLabels: false },
          sequence: { useMaxWidth: true },
        });
        mermaidInitialized = true;
      }
      const { svg } = await mermaid.render(`mm-mmd-${++renderSeq}`, this.code);
      if (token !== this.renderToken) return;

      const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
      const clean = sanitizeSvgElement(parsed.documentElement);
      const container = this.shadowRoot?.querySelector(".mmd-inner");
      if (container && clean) {
        const size = extractSvgSize(clean);
        this.baseWidth = size.width;
        this.baseHeight = size.height;
        container.replaceChildren(clean);
        this.applySvgZoom();
        this.errorText = "";
      } else {
        this.errorText = msg("Failed to render Mermaid diagram.");
      }
    } catch (err) {
      if (token !== this.renderToken) return;
      this.errorText =
        err instanceof Error ? err.message : msg("Failed to render Mermaid diagram.");
    }
  }

  private async copyCode(): Promise<void> {
    try {
      await navigator.clipboard?.writeText(this.code);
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
      return html`<p class="mmd-empty">${msg("Invalid Mermaid payload.")}</p>`;
    }

    return html`
      <div class="mmd-toolbar">
        ${this.caption ? html`<span class="mmd-caption">${this.caption}</span>` : null}
        <span class="mmd-spacer"></span>
        <button
          type="button"
          class="mmd-btn"
          data-action="zoom-out"
          @click=${() => {
            this.zoom = Math.max(0.5, Math.round((this.zoom - 0.25) * 100) / 100);
          }}
        >
          −
        </button>
        <span class="mmd-zoom">${Math.round(this.zoom * 100)}%</span>
        <button
          type="button"
          class="mmd-btn"
          data-action="zoom-in"
          @click=${() => {
            this.zoom = Math.min(3, Math.round((this.zoom + 0.25) * 100) / 100);
          }}
        >
          +
        </button>
        <button
          type="button"
          class="mmd-btn"
          @click=${() => {
            this.zoom = 1;
          }}
        >
          ${msg("Fit")}
        </button>
        <button type="button" class="mmd-btn" data-action="copy-code" @click=${this.copyCode}>
          ${this.copied ? msg("Copied") : msg("Copy code")}
        </button>
        <button
          type="button"
          class="mmd-btn"
          data-action="expand"
          @click=${() => {
            this.expanded = !this.expanded;
          }}
        >
          ${this.expanded ? msg("Collapse") : msg("Expand")}
        </button>
      </div>
      <div class="mm-mermaid-stage" style=${this.resizer.bodyStyle(this.expanded)}>
        ${
          this.errorText
            ? html`<p class="mmd-err" role="alert">${this.errorText}</p>`
            : html`<div class="mmd-inner"></div>`
        }
      </div>
      ${this.resizer.render(this.expanded)}
    `;
  }
}

customElements.define("metamong-mermaid", MetamongMermaid);
