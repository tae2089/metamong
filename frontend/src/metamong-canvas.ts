import { LitElement, css, html, type PropertyValues } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { styleMap } from "lit/directives/style-map.js";
import {
  COLUMNS,
  arrange,
  compact,
  moveBox,
  readLayouts,
  resizeBox,
  writeLayouts,
  type Boxes,
} from "./canvas-layout";
import "./metamong-surface-card";
import type { CardGrab, GrabMode } from "./metamong-surface-card";
import {
  listSurfaces,
  onInputClosed,
  onSurfaceChanged,
  type InputClose,
  type Surface,
} from "./wails";

type LoadState = "loading" | "ready" | "error";

/** Grid metrics in px. The styles below use them, so drag maths and layout agree (spec §4.9). */
const padding = 16;
const gap = 12;
const rowHeight = 40;
/** Below this canvas width cards stack in one column and cannot be dragged. */
const narrowWidth = 600;

/** A move or resize in progress. */
interface Drag {
  id: string;
  mode: GrabMode;
  pointerId: number;
  startX: number;
  startY: number;
  /** Pointer position of the last move. */
  x: number;
  y: number;
  /**
   * Boxes when the press started; every pointer move starts from them. A
   * surface change during the drag rearranges them.
   */
  start: Boxes;
  colPitch: number;
}

/**
 * Keeps the newer of two versions of the same surface. At the same revision
 * an ended form wins over a waiting copy (spec §5.2).
 */
function newer(a: Surface, b: Surface | undefined): Surface {
  if (b === undefined || b.revision < a.revision) return a;
  if (b.revision > a.revision) return b;
  return a.input === "waiting" && b.input !== undefined && b.input !== "waiting" ? b : a;
}

/**
 * Card list of one session. Same id updates in place, new id appends, matching the Go store.
 * Events and the initial list can arrive in any order, so each card keeps the
 * surface with the highest revision. An input:closed may also arrive before
 * the form it ends, so the canvas remembers each close and applies it to a
 * waiting form of the same revision.
 */
export class MetamongCanvas extends LitElement {
  static override properties = {
    sessionId: { attribute: false },
    surfaces: { state: true },
    loadState: { state: true },
    boxes: { state: true },
    narrow: { state: true },
  };

  /** The session whose surfaces this canvas shows. Set before connecting. */
  declare sessionId: string;
  declare surfaces: Surface[];
  declare loadState: LoadState;
  /** Box of each card on the grid. */
  declare boxes: Boxes;
  /** The canvas is too narrow for the grid (spec §4.9). */
  declare narrow: boolean;
  /** Boxes the user set in this session; they win over any other box. */
  private saved: Boxes = {};
  private drag?: Drag;
  private resizeObserver?: ResizeObserver;
  private unsubscribe?: () => void;
  private unsubscribeClosed?: () => void;
  /** The last input:closed per surface id. */
  private closes = new Map<string, InputClose>();

  static override styles = css`
    :host {
      display: block;
      padding: ${padding}px;
    }
    .grid {
      display: grid;
      /* minmax(0, 1fr) keeps a column from growing to a wide card, which
         would then overflow the canvas; content scrolls inside the card. */
      grid-template-columns: repeat(${COLUMNS}, minmax(0, 1fr));
      grid-auto-rows: ${rowHeight}px;
      gap: ${gap}px;
    }
    p {
      margin: 0 0 12px;
    }
    .empty {
      color: var(--mm-muted);
    }
    .error {
      color: var(--mm-danger);
    }
  `;

  constructor() {
    super();
    this.sessionId = "";
    this.surfaces = [];
    this.loadState = "loading";
    this.boxes = {};
    this.narrow = false;
  }

  override connectedCallback() {
    super.connectedCallback();
    // Subscribe before loading so a change during the load is not lost.
    this.unsubscribe = onSurfaceChanged((sessionId, s) => {
      if (sessionId === this.sessionId) this.apply(s);
    });
    this.unsubscribeClosed = onInputClosed((sessionId, c) => {
      if (sessionId === this.sessionId) this.close(c);
    });
    this.saved = readLayouts(this.sessionId);
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        this.narrow = this.getBoundingClientRect().width < narrowWidth;
      });
      this.resizeObserver.observe(this);
    }
    void this.load();
  }

  override disconnectedCallback() {
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    this.endDrag();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.unsubscribeClosed?.();
    this.unsubscribeClosed = undefined;
    super.disconnectedCallback();
  }

  protected override willUpdate(changed: PropertyValues<this>) {
    if (!changed.has("surfaces")) return;
    const d = this.drag;
    if (d === undefined) {
      this.boxes = arrange(this.surfaces, this.saved, this.boxes);
      return;
    }
    // Keep the drag preview and give a card that arrived its box.
    d.start = arrange(this.surfaces, this.saved, d.start);
    this.boxes = this.dragged(d);
  }

  private onGrab(e: CustomEvent<CardGrab>, id: string) {
    if (this.narrow || this.drag !== undefined || !(id in this.boxes)) return;
    const inner = this.getBoundingClientRect().width - 2 * padding;
    const colPitch = (inner - (COLUMNS - 1) * gap) / COLUMNS + gap;
    if (!(colPitch > gap)) return;
    const { mode, pointerId, x, y } = e.detail;
    this.drag = { id, mode, pointerId, startX: x, startY: y, x, y, start: this.boxes, colPitch };
    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("pointercancel", this.onPointerCancel);
  }

  private onPointerMove = (e: PointerEvent) => {
    const d = this.ours(e);
    if (d === undefined) return;
    d.x = e.clientX;
    d.y = e.clientY;
    this.boxes = this.dragged(d);
  };

  /** Drops the card, settles the grid and saves it if anything moved. */
  private onPointerUp = (e: PointerEvent) => {
    const d = this.ours(e);
    if (d === undefined) return;
    this.endDrag();
    d.x = e.clientX;
    d.y = e.clientY;
    const boxes = compact(this.dragged(d));
    this.boxes = boxes;
    if (JSON.stringify(boxes) === JSON.stringify(compact(d.start))) return;
    this.saved = boxes;
    writeLayouts(this.sessionId, boxes);
  };

  private onPointerCancel = (e: PointerEvent) => {
    const d = this.ours(e);
    if (d === undefined) return;
    this.endDrag();
    this.boxes = d.start;
  };

  /** The boxes with the dragged card moved or resized by whole grid cells. */
  private dragged(d: Drag): Boxes {
    const dx = Math.round((d.x - d.startX) / d.colPitch);
    const dy = Math.round((d.y - d.startY) / (rowHeight + gap));
    const b = d.start[d.id];
    return d.mode === "move"
      ? moveBox(d.start, d.id, b.x + dx, b.y + dy)
      : resizeBox(d.start, d.id, b.w + dx, b.h + dy);
  }

  /** The drag in progress if e comes from the pointer that started it. */
  private ours(e: PointerEvent): Drag | undefined {
    return this.drag?.pointerId === e.pointerId ? this.drag : undefined;
  }

  private endDrag() {
    this.drag = undefined;
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerCancel);
  }

  private async load() {
    let list: Surface[];
    try {
      list = await listSurfaces(this.sessionId);
    } catch {
      if (!this.isConnected) return;
      // Events still apply; the message tells the user earlier cards may be missing.
      this.loadState = "error";
      return;
    }
    // A closed tab no longer shows this canvas.
    if (!this.isConnected) return;
    // The list keeps store order. Surfaces that only arrived by event go after it.
    const seen = new Map(this.surfaces.map((s) => [s.id, s]));
    const ids = new Set(list.map((s) => s.id));
    this.surfaces = [
      ...list.map((s) => newer(this.ended(s), seen.get(s.id))),
      ...this.surfaces.filter((s) => !ids.has(s.id)),
    ];
    this.loadState = "ready";
  }

  private apply(received: Surface) {
    const s = this.ended(received);
    const i = this.surfaces.findIndex((x) => x.id === s.id);
    if (i === -1) {
      this.surfaces = [...this.surfaces, s];
    } else if (newer(this.surfaces[i], s) === s) {
      this.surfaces = this.surfaces.with(i, s);
    }
  }

  private close(c: InputClose) {
    this.closes.set(c.surface_id, c);
    const i = this.surfaces.findIndex((x) => x.id === c.surface_id);
    if (i === -1) return;
    const s = this.ended(this.surfaces[i]);
    if (s !== this.surfaces[i]) this.surfaces = this.surfaces.with(i, s);
  }

  /** Applies a remembered close to a waiting form of the same revision. */
  private ended(s: Surface): Surface {
    const c = this.closes.get(s.id);
    if (s.input !== "waiting" || c === undefined || c.revision !== s.revision) return s;
    return { ...s, input: c.status };
  }

  override render() {
    // In a narrow canvas cards stack in box order; the DOM order stays.
    const order = Object.keys(this.boxes).sort(
      (a, b) => this.boxes[a].y - this.boxes[b].y || this.boxes[a].x - this.boxes[b].x,
    );
    return html`
      ${this.renderStatus()}
      <div class="grid">
        ${repeat(
          this.surfaces,
          (s) => s.id,
          (s) =>
            html`<metamong-surface-card
              style=${styleMap(this.placement(s.id, order))}
              .sessionId=${this.sessionId}
              .surface=${s}
              .movable=${!this.narrow}
              @card-grab=${(e: CustomEvent<CardGrab>) => this.onGrab(e, s.id)}
            ></metamong-surface-card>`,
        )}
      </div>
    `;
  }

  private placement(id: string, order: string[]): Record<string, string> {
    const b = this.boxes[id];
    if (b === undefined) return {};
    if (this.narrow) {
      return {
        "grid-column": "1 / -1",
        "grid-row": `span ${b.h}`,
        order: String(order.indexOf(id)),
      };
    }
    return { "grid-column": `${b.x + 1} / span ${b.w}`, "grid-row": `${b.y + 1} / span ${b.h}` };
  }

  private renderStatus() {
    if (this.loadState === "error") {
      return html`<p class="error">Could not load surfaces. Earlier cards may be missing.</p>`;
    }
    if (this.surfaces.length > 0) {
      return null;
    }
    if (this.loadState === "loading") {
      return html`<p class="empty">Loading…</p>`;
    }
    return html`<p class="empty">No surfaces yet.</p>`;
  }
}

customElements.define("metamong-canvas", MetamongCanvas);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-canvas": MetamongCanvas;
  }
}
