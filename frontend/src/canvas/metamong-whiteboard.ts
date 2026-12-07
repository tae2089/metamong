import { msg } from "@lit/localize";
import { LitElement, css, html, svg, type PropertyValues, type SVGTemplateResult } from "lit";

export type WhiteboardTool =
  "select" | "pan" | "rect" | "ellipse" | "diamond" | "arrow" | "path" | "text" | "eraser";

export type WhiteboardElementType =
  "rect" | "ellipse" | "diamond" | "arrow" | "line" | "text" | "path";

export interface WhiteboardElement {
  id: string;
  type: WhiteboardElementType;
  x: number;
  y: number;
  w?: number;
  h?: number;
  x2?: number;
  y2?: number;
  from?: string;
  to?: string;
  points?: Array<[number, number]>;
  label?: string;
  stroke?: string;
  fill?: string;
}

export interface WhiteboardPayload {
  elements?: WhiteboardElement[];
}

const PALETTE = ["#e8eaed", "#60a5fa", "#34d399", "#fbbf24", "#f87171", "#c084fc"] as const;

const VALID_TYPES = new Set<string>([
  "rect",
  "ellipse",
  "diamond",
  "arrow",
  "line",
  "text",
  "path",
]);

/** Reports whether a shape fill color is bright enough to require dark label text. */
export function isLightFill(color?: string): boolean {
  if (!color) return false;
  const c = color.trim().toLowerCase();
  let r: number;
  let g: number;
  let b: number;
  let a = 1;
  const hex3 = /^#([0-9a-f]{3})$/.exec(c);
  const hex6 = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(c);
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(c);
  if (hex3) {
    r = parseInt(hex3[1][0] + hex3[1][0], 16);
    g = parseInt(hex3[1][1] + hex3[1][1], 16);
    b = parseInt(hex3[1][2] + hex3[1][2], 16);
  } else if (hex6) {
    r = parseInt(hex6[1].slice(0, 2), 16);
    g = parseInt(hex6[1].slice(2, 4), 16);
    b = parseInt(hex6[1].slice(4, 6), 16);
  } else if (rgb) {
    r = Number(rgb[1]);
    g = Number(rgb[2]);
    b = Number(rgb[3]);
    a = rgb[4] !== undefined ? Number(rgb[4]) : 1;
  } else {
    return false;
  }
  if (a < 0.45) return false;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.55;
}

function num(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function strVal(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function normalizePoints(raw: unknown): Array<[number, number]> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const pts: Array<[number, number]> = [];
  for (const item of raw) {
    if (Array.isArray(item) && item.length >= 2) {
      pts.push([num(item[0]), num(item[1])]);
    }
  }
  return pts.length > 0 ? pts : undefined;
}

/** Normalizes an untrusted AI/saved whiteboard payload into safe typed elements. */
export function normalizeWhiteboardPayload(raw: unknown): WhiteboardElement[] {
  if (!raw || typeof raw !== "object") return [];
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.elements)) return [];
  const out: WhiteboardElement[] = [];
  for (let i = 0; i < obj.elements.length; i++) {
    const item = obj.elements[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const rawType = typeof rec.type === "string" ? rec.type : "rect";
    const type: WhiteboardElementType = VALID_TYPES.has(rawType)
      ? (rawType as WhiteboardElementType)
      : "rect";
    const id = strVal(rec.id) ?? `el-${i + 1}`;
    out.push({
      id,
      type,
      x: num(rec.x),
      y: num(rec.y),
      w: rec.w !== undefined ? Math.max(8, num(rec.w, 120)) : undefined,
      h: rec.h !== undefined ? Math.max(8, num(rec.h, 60)) : undefined,
      x2: rec.x2 !== undefined ? num(rec.x2) : undefined,
      y2: rec.y2 !== undefined ? num(rec.y2) : undefined,
      from: strVal(rec.from),
      to: strVal(rec.to),
      points: normalizePoints(rec.points),
      label: typeof rec.label === "string" ? rec.label : undefined,
      stroke: strVal(rec.stroke),
      fill: strVal(rec.fill),
    });
  }
  return out;
}

interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

function elementBounds(el: WhiteboardElement): Bounds {
  if (el.type === "path" && el.points && el.points.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [px, py] of el.points) {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    return { x: minX, y: minY, w: Math.max(12, maxX - minX), h: Math.max(12, maxY - minY) };
  }
  if (el.type === "arrow" || el.type === "line") {
    const x2 = el.x2 ?? el.x + 80;
    const y2 = el.y2 ?? el.y;
    return {
      x: Math.min(el.x, x2),
      y: Math.min(el.y, y2),
      w: Math.max(12, Math.abs(x2 - el.x)),
      h: Math.max(12, Math.abs(y2 - el.y)),
    };
  }
  if (el.type === "text") {
    const textW = Math.max(60, (el.label?.length ?? 4) * 8);
    return { x: el.x, y: el.y, w: el.w ?? textW, h: el.h ?? 26 };
  }
  return { x: el.x, y: el.y, w: el.w ?? 120, h: el.h ?? 60 };
}

function edgePoint(b: Bounds, targetX: number, targetY: number): [number, number] {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const dx = targetX - cx;
  const dy = targetY - cy;
  if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return [cx, cy];
  const hw = b.w / 2;
  const hh = b.h / 2;
  const sx = Math.abs(dx) > 0 ? hw / Math.abs(dx) : Infinity;
  const sy = Math.abs(dy) > 0 ? hh / Math.abs(dy) : Infinity;
  const scale = Math.min(sx, sy);
  return [Math.round(cx + dx * scale), Math.round(cy + dy * scale)];
}

/** Computes start and end coordinates for an arrow/line, snapping to `from`/`to` node edges. */
export function computeArrowEndpoints(
  el: WhiteboardElement,
  elements: WhiteboardElement[],
): { x1: number; y1: number; x2: number; y2: number } {
  const fromEl = el.from ? elements.find((n) => n.id === el.from) : undefined;
  const toEl = el.to ? elements.find((n) => n.id === el.to) : undefined;

  let x1 = el.x;
  let y1 = el.y;
  let x2 = el.x2 ?? el.x + 80;
  let y2 = el.y2 ?? el.y;

  if (fromEl && toEl) {
    const fb = elementBounds(fromEl);
    const tb = elementBounds(toEl);
    const [sx, sy] = edgePoint(fb, tb.x + tb.w / 2, tb.y + tb.h / 2);
    const [ex, ey] = edgePoint(tb, fb.x + fb.w / 2, fb.y + fb.h / 2);
    x1 = sx;
    y1 = sy;
    x2 = ex;
    y2 = ey;
  } else if (fromEl) {
    const fb = elementBounds(fromEl);
    [x1, y1] = edgePoint(fb, x2, y2);
  } else if (toEl) {
    const tb = elementBounds(toEl);
    [x2, y2] = edgePoint(tb, x1, y1);
  }
  return { x1, y1, x2, y2 };
}

type DragState =
  | { kind: "none" }
  | { kind: "pan"; startClientX: number; startClientY: number; origPanX: number; origPanY: number }
  | {
      kind: "move";
      id: string;
      startX: number;
      startY: number;
      origX: number;
      origY: number;
      origX2?: number;
      origY2?: number;
      origPoints?: Array<[number, number]>;
      pushedUndo: boolean;
    }
  | { kind: "draw"; draftEl: WhiteboardElement };

/** Interactive Excalidraw-style whiteboard card rendered cleanly in SVG + Lit. */
export class MetamongWhiteboard extends LitElement {
  static override properties = {
    payload: { attribute: false },
    elements: { state: true },
    tool: { state: true },
    strokeColor: { state: true },
    selectedId: { state: true },
    editingId: { state: true },
    editingText: { state: true },
    zoom: { state: true },
    panX: { state: true },
    panY: { state: true },
    canUndo: { state: true },
    height: { state: true },
    expanded: { state: true },
  };

  declare payload: unknown;
  declare private elements: WhiteboardElement[];
  declare private tool: WhiteboardTool;
  declare private strokeColor: string;
  declare private selectedId: string;
  declare private editingId: string;
  declare private editingText: string;
  declare private zoom: number;
  declare private panX: number;
  declare private panY: number;
  declare private canUndo: boolean;
  declare private height: number;
  declare private expanded: boolean;

  private undoStack: WhiteboardElement[][] = [];
  private drag: DragState = { kind: "none" };
  private nextSeq = 1;
  private pendingFit = false;
  private resizeStartY = 0;
  private resizeStartH = 460;

  constructor() {
    super();
    this.payload = undefined;
    this.elements = [];
    this.tool = "select";
    this.strokeColor = PALETTE[0];
    this.selectedId = "";
    this.editingId = "";
    this.editingText = "";
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.canUndo = false;
    this.height = 460;
    this.expanded = false;
  }

  override disconnectedCallback(): void {
    window.removeEventListener("pointermove", this.onResizeMove);
    window.removeEventListener("pointerup", this.onResizeEnd);
    super.disconnectedCallback();
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("payload")) {
      this.elements = normalizeWhiteboardPayload(this.payload);
      this.undoStack = [];
      this.canUndo = false;
      this.selectedId = "";
      this.editingId = "";
      this.pendingFit = this.elements.length > 0;
    }
  }

  protected override updated(): void {
    if (!this.pendingFit) return;
    this.pendingFit = false;
    const svgEl = this.renderRoot.querySelector("svg.wb-svg");
    const rect = svgEl?.getBoundingClientRect();
    if (rect && rect.width > 40 && rect.height > 40) {
      this.fitToContent();
    }
  }

  private pushUndo(): void {
    this.undoStack = [...this.undoStack.slice(-29), this.elements.map((e) => ({ ...e }))];
    this.canUndo = this.undoStack.length > 0;
  }

  private handleUndo(): void {
    if (this.undoStack.length === 0) return;
    const prev = this.undoStack[this.undoStack.length - 1];
    this.undoStack = this.undoStack.slice(0, -1);
    this.elements = prev;
    this.canUndo = this.undoStack.length > 0;
    this.selectedId = "";
    this.emitEdit();
  }

  private emitEdit(): void {
    this.dispatchEvent(
      new CustomEvent("metamong-payload-edit", {
        detail: { payload: { elements: this.elements } },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private deleteElement(id: string): void {
    if (!id) return;
    this.pushUndo();
    this.elements = this.elements.filter((e) => e.id !== id);
    if (this.selectedId === id) this.selectedId = "";
    this.emitEdit();
  }

  private svgCoords(clientX: number, clientY: number): { x: number; y: number } {
    const svgEl = this.renderRoot.querySelector("svg.wb-svg");
    const rect = svgEl?.getBoundingClientRect();
    const ox = rect && rect.width > 0 ? rect.left : 0;
    const oy = rect && rect.height > 0 ? rect.top : 0;
    return {
      x: Math.round((clientX - ox - this.panX) / this.zoom),
      y: Math.round((clientY - oy - this.panY) / this.zoom),
    };
  }

  private makeId(): string {
    const id = `wb-${Date.now().toString(36)}-${this.nextSeq}`;
    this.nextSeq += 1;
    return id;
  }

  private fitToContent(): void {
    if (this.elements.length === 0) {
      this.zoom = 1;
      this.panX = 0;
      this.panY = 0;
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const el of this.elements) {
      const b = elementBounds(el);
      if (b.x < minX) minX = b.x;
      if (b.y < minY) minY = b.y;
      if (b.x + b.w > maxX) maxX = b.x + b.w;
      if (b.y + b.h > maxY) maxY = b.y + b.h;
    }
    const svgEl = this.renderRoot.querySelector("svg.wb-svg");
    const rect = svgEl?.getBoundingClientRect();
    const vw = rect && rect.width > 40 ? rect.width : 560;
    const vh = rect && rect.height > 40 ? rect.height : 360;
    const cw = Math.max(40, maxX - minX + 48);
    const ch = Math.max(40, maxY - minY + 48);
    const nextZoom = Math.min(1.5, Math.max(0.4, Math.min(vw / cw, vh / ch)));
    this.zoom = Math.round(nextZoom * 20) / 20;
    this.panX = Math.round((vw - (maxX - minX) * this.zoom) / 2 - minX * this.zoom);
    this.panY = Math.round((vh - (maxY - minY) * this.zoom) / 2 - minY * this.zoom);
  }

  private adjustZoom(delta: number): void {
    const next = Math.min(2.5, Math.max(0.3, Math.round((this.zoom + delta) * 10) / 10));
    this.zoom = next;
  }

  private startLabelEdit(el: WhiteboardElement): void {
    if (el.type === "path") return;
    this.editingId = el.id;
    this.editingText = el.label ?? "";
    void this.updateComplete.then(() => {
      const input = this.renderRoot.querySelector(".wb-label-input") as HTMLInputElement | null;
      input?.focus();
      input?.select();
    });
  }

  private commitLabelEdit(): void {
    if (!this.editingId) return;
    const id = this.editingId;
    const text = this.editingText;
    this.editingId = "";
    this.editingText = "";
    this.pushUndo();
    this.elements = this.elements.map((e) => (e.id === id ? { ...e, label: text } : e));
    this.emitEdit();
  }

  private onElementPointerDown(e: PointerEvent, el: WhiteboardElement): void {
    if (e.button !== 0) return;
    if (this.tool === "eraser") {
      e.stopPropagation();
      this.deleteElement(el.id);
      return;
    }
    if (this.tool !== "select") return;
    e.stopPropagation();
    this.selectedId = el.id;
    const pt = this.svgCoords(e.clientX, e.clientY);
    this.drag = {
      kind: "move",
      id: el.id,
      startX: pt.x,
      startY: pt.y,
      origX: el.x,
      origY: el.y,
      origX2: el.x2,
      origY2: el.y2,
      origPoints: el.points ? el.points.map(([px, py]) => [px, py]) : undefined,
      pushedUndo: false,
    };
  }

  private onSvgPointerDown(e: PointerEvent): void {
    if (e.button === 1 || this.tool === "pan") {
      this.drag = {
        kind: "pan",
        startClientX: e.clientX,
        startClientY: e.clientY,
        origPanX: this.panX,
        origPanY: this.panY,
      };
      return;
    }
    if (e.button !== 0) return;
    const pt = this.svgCoords(e.clientX, e.clientY);
    if (this.tool === "select" || this.tool === "eraser") {
      this.selectedId = "";
      return;
    }
    if (this.tool === "text") {
      const created: WhiteboardElement = {
        id: this.makeId(),
        type: "text",
        x: pt.x,
        y: pt.y,
        label: "Text",
        stroke: this.strokeColor,
      };
      this.pushUndo();
      this.elements = [...this.elements, created];
      this.selectedId = created.id;
      this.tool = "select";
      this.emitEdit();
      this.startLabelEdit(created);
      return;
    }
    const base: WhiteboardElement =
      this.tool === "path"
        ? {
            id: this.makeId(),
            type: "path",
            x: pt.x,
            y: pt.y,
            points: [[pt.x, pt.y]],
            stroke: this.strokeColor,
          }
        : this.tool === "arrow"
          ? {
              id: this.makeId(),
              type: "arrow",
              x: pt.x,
              y: pt.y,
              x2: pt.x,
              y2: pt.y,
              stroke: this.strokeColor,
            }
          : {
              id: this.makeId(),
              type: this.tool,
              x: pt.x,
              y: pt.y,
              w: 4,
              h: 4,
              stroke: this.strokeColor,
            };
    this.drag = { kind: "draw", draftEl: base };
  }

  private onSvgPointerMove(e: PointerEvent): void {
    if (this.drag.kind === "none") return;
    if (this.drag.kind === "pan") {
      this.panX = this.drag.origPanX + (e.clientX - this.drag.startClientX);
      this.panY = this.drag.origPanY + (e.clientY - this.drag.startClientY);
      return;
    }
    const pt = this.svgCoords(e.clientX, e.clientY);
    if (this.drag.kind === "move") {
      const dx = pt.x - this.drag.startX;
      const dy = pt.y - this.drag.startY;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      if (!this.drag.pushedUndo) {
        this.pushUndo();
        this.drag.pushedUndo = true;
      }
      const { id, origX, origY, origX2, origY2, origPoints } = this.drag;
      this.elements = this.elements.map((el) => {
        if (el.id !== id) return el;
        return {
          ...el,
          x: origX + dx,
          y: origY + dy,
          x2: origX2 !== undefined ? origX2 + dx : el.x2,
          y2: origY2 !== undefined ? origY2 + dy : el.y2,
          points: origPoints ? origPoints.map(([px, py]) => [px + dx, py + dy]) : el.points,
        };
      });
      return;
    }
    const draft = this.drag.draftEl;
    if (draft.type === "path") {
      this.drag.draftEl = {
        ...draft,
        points: [...(draft.points ?? []), [pt.x, pt.y]],
      };
    } else if (draft.type === "arrow" || draft.type === "line") {
      this.drag.draftEl = { ...draft, x2: pt.x, y2: pt.y };
    } else {
      const x = Math.min(draft.x, pt.x);
      const y = Math.min(draft.y, pt.y);
      const w = Math.max(8, Math.abs(pt.x - draft.x));
      const h = Math.max(8, Math.abs(pt.y - draft.y));
      this.drag.draftEl = { ...draft, x, y, w, h };
    }
    this.requestUpdate();
  }

  private onSvgPointerUp(): void {
    if (this.drag.kind === "draw") {
      const el = this.drag.draftEl;
      const valid =
        el.type === "path"
          ? (el.points?.length ?? 0) >= 2
          : el.type === "arrow" || el.type === "line"
            ? Math.hypot((el.x2 ?? el.x) - el.x, (el.y2 ?? el.y) - el.y) >= 8
            : (el.w ?? 0) >= 12 && (el.h ?? 0) >= 12;
      if (valid) {
        this.pushUndo();
        this.elements = [...this.elements, el];
        this.selectedId = el.id;
        this.emitEdit();
      }
    } else if (this.drag.kind === "move" && this.drag.pushedUndo) {
      this.emitEdit();
    }
    this.drag = { kind: "none" };
  }

  private onWheel = (e: WheelEvent): void => {
    if (!e.metaKey && !e.ctrlKey) return;
    e.preventDefault();
    this.adjustZoom(e.deltaY < 0 ? 0.1 : -0.1);
  };

  private onResizeStart = (e: PointerEvent): void => {
    if (e.button !== 0 || this.expanded) return;
    e.preventDefault();
    e.stopPropagation();
    this.resizeStartY = e.clientY;
    this.resizeStartH = this.height;
    window.addEventListener("pointermove", this.onResizeMove);
    window.addEventListener("pointerup", this.onResizeEnd);
  };

  private onResizeMove = (e: PointerEvent): void => {
    const next = Math.min(
      960,
      Math.max(220, Math.round(this.resizeStartH + (e.clientY - this.resizeStartY))),
    );
    this.height = next;
  };

  private onResizeEnd = (): void => {
    window.removeEventListener("pointermove", this.onResizeMove);
    window.removeEventListener("pointerup", this.onResizeEnd);
  };

  private toggleExpand(): void {
    this.expanded = !this.expanded;
    this.pendingFit = this.elements.length > 0;
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.editingId) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      this.handleUndo();
      return;
    }
    if ((e.key === "Backspace" || e.key === "Delete") && this.selectedId) {
      e.preventDefault();
      this.deleteElement(this.selectedId);
      return;
    }
    if (e.key === "Escape") {
      if (this.expanded) {
        this.expanded = false;
        this.pendingFit = this.elements.length > 0;
        return;
      }
      this.tool = "select";
      this.selectedId = "";
    }
  };

  private renderElement(el: WhiteboardElement, isPreview = false): SVGTemplateResult {
    const stroke = el.stroke ?? "#e8eaed";
    const fill = el.fill ?? "rgba(96, 165, 250, 0.08)";
    const selected = !isPreview && el.id === this.selectedId;
    const cls = `wb-el ${selected ? "selected" : ""}`;

    if (el.type === "arrow" || el.type === "line") {
      const { x1, y1, x2, y2 } = computeArrowEndpoints(el, this.elements);
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      return svg`
        <g
          class=${cls}
          @pointerdown=${(e: PointerEvent) => this.onElementPointerDown(e, el)}
          @dblclick=${() => this.startLabelEdit(el)}
        >
          <line
            class="wb-arrow"
            x1=${x1}
            y1=${y1}
            x2=${x2}
            y2=${y2}
            stroke=${stroke}
            stroke-width="2"
            marker-end=${el.type === "arrow" ? "url(#wb-arrowhead)" : ""}
          />
          ${
            el.label
              ? svg`<text class="wb-label" x=${mx} y=${my - 6} text-anchor="middle">${el.label}</text>`
              : null
          }
        </g>
      `;
    }

    if (el.type === "path") {
      const pts = el.points ?? [];
      const d = pts.map(([px, py], i) => `${i === 0 ? "M" : "L"}${px} ${py}`).join(" ");
      return svg`
        <g class=${cls} @pointerdown=${(e: PointerEvent) => this.onElementPointerDown(e, el)}>
          <path class="wb-pen" d=${d} fill="none" stroke=${stroke} stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
        </g>
      `;
    }

    if (el.type === "text") {
      return svg`
        <g
          class=${cls}
          @pointerdown=${(e: PointerEvent) => this.onElementPointerDown(e, el)}
          @dblclick=${() => this.startLabelEdit(el)}
        >
          <text class="wb-text" x=${el.x} y=${el.y + 16} fill=${stroke}>${el.label || "Text"}</text>
        </g>
      `;
    }

    const w = el.w ?? 120;
    const h = el.h ?? 60;
    const cx = el.x + w / 2;
    const cy = el.y + h / 2;
    const labelColor = isLightFill(fill) ? "#111827" : "#e8eaed";

    return svg`
      <g
        class=${cls}
        @pointerdown=${(e: PointerEvent) => this.onElementPointerDown(e, el)}
        @dblclick=${() => this.startLabelEdit(el)}
      >
        ${
          el.type === "ellipse"
            ? svg`<ellipse class="wb-shape" cx=${cx} cy=${cy} rx=${w / 2} ry=${h / 2} stroke=${stroke} fill=${fill} stroke-width="1.75" />`
            : el.type === "diamond"
              ? svg`<polygon class="wb-shape" points="${cx},${el.y} ${el.x + w},${cy} ${cx},${el.y + h} ${el.x},${cy}" stroke=${stroke} fill=${fill} stroke-width="1.75" />`
              : svg`<rect class="wb-shape" x=${el.x} y=${el.y} width=${w} height=${h} rx="8" stroke=${stroke} fill=${fill} stroke-width="1.75" />`
        }
        ${
          el.label
            ? svg`<text class="wb-label" x=${cx} y=${cy + 4} fill=${labelColor} text-anchor="middle">${el.label}</text>`
            : null
        }
      </g>
    `;
  }

  override render() {
    const tools: Array<{ id: WhiteboardTool; label: string; glyph: string }> = [
      { id: "select", label: msg("Select"), glyph: "↖" },
      { id: "pan", label: msg("Pan"), glyph: "✋" },
      { id: "rect", label: msg("Rectangle"), glyph: "□" },
      { id: "ellipse", label: msg("Ellipse"), glyph: "○" },
      { id: "diamond", label: msg("Diamond"), glyph: "◇" },
      { id: "arrow", label: msg("Arrow"), glyph: "↗" },
      { id: "path", label: msg("Pen"), glyph: "✎" },
      { id: "text", label: msg("Text"), glyph: "T" },
      { id: "eraser", label: msg("Eraser"), glyph: "⌫" },
    ];
    const preview = this.drag.kind === "draw" ? this.drag.draftEl : null;

    return html`
      <div
        class="wb-wrap tool-${this.tool} ${this.expanded ? "expanded" : ""}"
        style=${this.expanded ? "" : `height:${this.height}px`}
        tabindex="0"
        @keydown=${this.onKeyDown}
      >
        <div class="wb-toolbar" role="toolbar" aria-label=${msg("Whiteboard tools")}>
          <div class="wb-group">
            ${tools.map(
              (t) => html`
                <button
                  type="button"
                  class="wb-btn ${this.tool === t.id ? "active" : ""}"
                  data-tool=${t.id}
                  aria-label=${t.label}
                  aria-pressed=${this.tool === t.id ? "true" : "false"}
                  @click=${() => {
                    this.tool = t.id;
                  }}
                >
                  ${t.glyph}
                </button>
              `,
            )}
          </div>
          <span class="wb-sep"></span>
          <div class="wb-group">
            ${PALETTE.map(
              (c) => html`
                <button
                  type="button"
                  class="wb-swatch ${this.strokeColor === c ? "active" : ""}"
                  style="background:${c}"
                  aria-label=${c}
                  @click=${() => {
                    this.strokeColor = c;
                  }}
                ></button>
              `,
            )}
          </div>
          <span class="wb-sep"></span>
          <div class="wb-group">
            <button
              type="button"
              class="wb-btn"
              data-action="undo"
              aria-label=${msg("Undo")}
              ?disabled=${!this.canUndo}
              @click=${() => this.handleUndo()}
            >
              ↶
            </button>
            <button
              type="button"
              class="wb-btn"
              data-action="zoom-out"
              aria-label=${msg("Zoom out")}
              @click=${() => this.adjustZoom(-0.2)}
            >
              −
            </button>
            <span class="wb-zoom-pct">${Math.round(this.zoom * 100)}%</span>
            <button
              type="button"
              class="wb-btn"
              data-action="zoom-in"
              aria-label=${msg("Zoom in")}
              @click=${() => this.adjustZoom(0.2)}
            >
              +
            </button>
            <button
              type="button"
              class="wb-btn wb-fit-btn"
              data-action="fit"
              @click=${() => this.fitToContent()}
            >
              ${msg("Fit")}
            </button>
            <button
              type="button"
              class="wb-btn"
              data-action="expand"
              aria-label=${this.expanded ? msg("Collapse") : msg("Expand")}
              @click=${() => this.toggleExpand()}
            >
              ${this.expanded ? "✕" : "⛶"}
            </button>
          </div>
        </div>

        ${
          this.editingId
            ? html`<div class="wb-edit-bar">
                <input
                  class="wb-label-input"
                  type="text"
                  .value=${this.editingText}
                  aria-label=${msg("Edit label")}
                  @input=${(e: Event) => {
                    this.editingText = (e.target as HTMLInputElement).value;
                  }}
                  @keydown=${(e: KeyboardEvent) => {
                    if (e.key === "Enter") this.commitLabelEdit();
                    if (e.key === "Escape") {
                      this.editingId = "";
                      this.editingText = "";
                    }
                  }}
                  @blur=${() => this.commitLabelEdit()}
                />
              </div>`
            : ""
        }

        <svg
          class="wb-svg"
          @pointerdown=${this.onSvgPointerDown}
          @pointermove=${this.onSvgPointerMove}
          @pointerup=${this.onSvgPointerUp}
          @wheel=${this.onWheel}
        >
          <defs>
            <marker
              id="wb-arrowhead"
              markerWidth="8"
              markerHeight="8"
              refX="7"
              refY="3.5"
              orient="auto"
            >
              <polygon points="0 0, 8 3.5, 0 7" fill="#9ca3af" />
            </marker>
          </defs>
          <g transform="translate(${this.panX}, ${this.panY}) scale(${this.zoom})">
            ${this.elements.map((el) => this.renderElement(el))}
            ${preview ? this.renderElement(preview, true) : null}
          </g>
        </svg>
        ${
          this.expanded
            ? ""
            : html`<div
                class="wb-resizer"
                role="separator"
                aria-orientation="horizontal"
                aria-label=${msg("Resize whiteboard height")}
                @pointerdown=${this.onResizeStart}
              >
                <span class="wb-resizer-pill"></span>
              </div>`
        }
      </div>
    `;
  }

  static override styles = css`
    :host {
      display: block;
    }
    .wb-wrap {
      position: relative;
      display: flex;
      flex-direction: column;
      min-height: 220px;
      border-radius: 10px;
      background-color: #0e1118;
      background-image: radial-gradient(rgba(255, 255, 255, 0.08) 1px, transparent 1px);
      background-size: 18px 18px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      overflow: hidden;
      outline: none;
      user-select: none;
    }
    .wb-wrap.expanded {
      position: fixed;
      inset: 16px;
      z-index: 9000;
      height: auto;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.78);
    }
    .wb-toolbar {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      padding: 6px 8px;
      background: rgba(18, 21, 29, 0.92);
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    }
    .wb-group {
      display: inline-flex;
      align-items: center;
      gap: 3px;
    }
    .wb-sep {
      width: 1px;
      height: 16px;
      background: rgba(255, 255, 255, 0.1);
      margin: 0 2px;
    }
    .wb-btn {
      min-width: 26px;
      height: 24px;
      padding: 0 6px;
      border: 1px solid transparent;
      border-radius: 6px;
      background: transparent;
      color: #b4b9c5;
      font-size: 12px;
      cursor: pointer;
    }
    .wb-btn:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.08);
      color: #fff;
    }
    .wb-btn.active {
      background: rgba(59, 130, 246, 0.25);
      border-color: rgba(96, 165, 250, 0.5);
      color: #fff;
    }
    .wb-btn:disabled {
      opacity: 0.35;
      cursor: default;
    }
    .wb-swatch {
      width: 14px;
      height: 14px;
      padding: 0;
      border-radius: 999px;
      border: 1.5px solid rgba(255, 255, 255, 0.2);
      cursor: pointer;
    }
    .wb-swatch.active {
      outline: 2px solid #60a5fa;
      outline-offset: 1px;
    }
    .wb-zoom-pct {
      font-size: 11px;
      color: #9ca3af;
      min-width: 36px;
      text-align: center;
    }
    .wb-edit-bar {
      position: absolute;
      top: 44px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 5;
      background: #1a1e29;
      border: 1px solid rgba(96, 165, 250, 0.6);
      border-radius: 8px;
      padding: 4px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
    }
    .wb-label-input {
      background: transparent;
      border: none;
      color: #f3f4f6;
      font-size: 12.5px;
      outline: none;
      width: 180px;
      padding: 2px 6px;
    }
    .wb-svg {
      flex: 1;
      width: 100%;
      min-height: 160px;
      display: block;
      cursor: crosshair;
    }
    .wb-resizer {
      height: 12px;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: ns-resize;
      background: rgba(18, 21, 29, 0.85);
      border-top: 1px solid rgba(255, 255, 255, 0.06);
      flex-shrink: 0;
    }
    .wb-resizer-pill {
      width: 36px;
      height: 3px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.22);
    }
    .wb-resizer:hover .wb-resizer-pill {
      background: rgba(96, 165, 250, 0.75);
    }
    .tool-select .wb-svg {
      cursor: default;
    }
    .tool-pan .wb-svg {
      cursor: grab;
    }
    .wb-el {
      cursor: move;
    }
    .wb-el.selected .wb-shape,
    .wb-el.selected .wb-arrow,
    .wb-el.selected .wb-pen {
      filter: drop-shadow(0 0 4px rgba(96, 165, 250, 0.75));
    }
    .wb-label,
    .wb-text {
      fill: #e8eaed;
      font-size: 12.5px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      pointer-events: none;
    }
  `;
}

customElements.define("metamong-whiteboard", MetamongWhiteboard);
