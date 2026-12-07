import { msg } from "@lit/localize";
import { css, html, type ReactiveController, type ReactiveControllerHost } from "lit";

export interface HeightResizerOptions {
  initialHeight?: number;
  min?: number;
  max?: number;
  measure?: () => number;
}

export const heightResizerStyles = css`
  .mm-resizer {
    height: 12px;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: ns-resize;
    background: rgba(18, 21, 29, 0.85);
    border-top: 1px solid rgba(255, 255, 255, 0.06);
    flex-shrink: 0;
    user-select: none;
  }
  .mm-resizer-pill {
    width: 36px;
    height: 3px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.22);
  }
  .mm-resizer:hover .mm-resizer-pill {
    background: rgba(96, 165, 250, 0.75);
  }
`;

/** Adds a bottom drag-to-resize handle for card body height. */
export class HeightResizerController implements ReactiveController {
  height: number | undefined;
  resizing = false;

  private readonly host: ReactiveControllerHost;
  private readonly min: number;
  private readonly max: number;
  private readonly measure?: () => number;
  private startY = 0;
  private startH = 0;

  constructor(host: ReactiveControllerHost, opts: HeightResizerOptions = {}) {
    this.host = host;
    this.height = opts.initialHeight;
    this.min = opts.min ?? 160;
    this.max = opts.max ?? 960;
    this.measure = opts.measure;
    host.addController(this);
  }

  hostDisconnected(): void {
    this.stopListening();
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    this.startY = e.clientY;
    this.startH = this.height ?? Math.max(this.min, this.measure?.() || 360);
    this.resizing = true;
    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    this.host.requestUpdate();
  };

  private onPointerMove = (e: PointerEvent): void => {
    const next = Math.min(
      this.max,
      Math.max(this.min, Math.round(this.startH + (e.clientY - this.startY))),
    );
    this.height = next;
    this.host.requestUpdate();
  };

  private onPointerUp = (): void => {
    this.stopListening();
    this.host.requestUpdate();
  };

  private stopListening(): void {
    this.resizing = false;
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
  }

  /** Returns inline CSS for the scrollable body container when a custom height is set. */
  bodyStyle(expanded = false): string {
    if (expanded || this.height === undefined) return "";
    return `height:${this.height}px;max-height:none;`;
  }

  /** Renders the bottom horizontal drag separator unless hidden (e.g. expanded). */
  render(hidden = false) {
    if (hidden) return null;
    return html`<div
      class="mm-resizer"
      role="separator"
      aria-orientation="horizontal"
      aria-label=${msg("Resize height")}
      @pointerdown=${this.onPointerDown}
    >
      <span class="mm-resizer-pill"></span>
    </div>`;
  }
}
