// Card placement on the 12-column canvas grid (spec §4.9). Pure functions
// plus the per-session localStorage copy of the boxes the user set.
import type { Layout } from "./wails";

/** Columns of the canvas grid. */
export const COLUMNS = 12;
const minW = 2;
const minH = 2;
const maxH = 40;
/** Size of a card that has no box yet. */
const newW = COLUMNS;
const newH = 8;

/** Boxes by surface id. */
export type Boxes = Record<string, Layout>;

/** A saved box belongs to the card's page. Old boxes belong to the default page. */
export type SavedBoxes = Record<string, Layout & { page?: string }>;

/** What arrange needs from a surface. */
export interface Placeable {
  id: string;
  layout?: Layout;
}

/**
 * Returns the box of every surface. A card uses the box the user saved, then
 * the agent's layout, then its current box. A card with none of them goes
 * full width below the others. Overlaps are then resolved by compact.
 */
export function arrange(surfaces: Placeable[], saved: Boxes, current: Boxes): Boxes {
  const boxes: Boxes = {};
  const fresh: string[] = [];
  for (const s of surfaces) {
    const b = saved[s.id] ?? s.layout ?? current[s.id];
    if (b === undefined) fresh.push(s.id);
    else boxes[s.id] = { x: b.x, y: b.y, w: b.w, h: b.h };
  }
  for (const id of fresh) {
    boxes[id] = { x: 0, y: bottom(boxes), w: newW, h: newH };
  }
  return compact(boxes);
}

/**
 * Removes overlaps and empty rows. Cards settle from the top, and from the
 * left within a row: each moves up while the rows above are free, then down
 * past any card it overlaps. A pinned card (the one being dragged) keeps its
 * box and settles first.
 */
export function compact(boxes: Boxes, pinned?: string): Boxes {
  const order = Object.keys(boxes)
    .filter((id) => id !== pinned)
    .sort((a, b) => boxes[a].y - boxes[b].y || boxes[a].x - boxes[b].x);
  const placed: Layout[] = [];
  const out: Boxes = {};
  if (pinned !== undefined && pinned in boxes) {
    out[pinned] = { ...boxes[pinned] };
    placed.push(out[pinned]);
  }
  for (const id of order) {
    const b = { ...boxes[id] };
    while (b.y > 0 && hit({ ...b, y: b.y - 1 }, placed) === undefined) b.y--;
    for (let c = hit(b, placed); c !== undefined; c = hit(b, placed)) b.y = c.y + c.h;
    out[id] = b;
    placed.push(b);
  }
  return out;
}

/** Moves one card to column x and row y, kept inside the grid. */
export function moveBox(boxes: Boxes, id: string, x: number, y: number): Boxes {
  const b = boxes[id];
  return compact(
    { ...boxes, [id]: { ...b, x: clamp(x, 0, COLUMNS - b.w), y: Math.max(0, y) } },
    id,
  );
}

/** Resizes one card to w columns and h rows, kept inside the limits. */
export function resizeBox(boxes: Boxes, id: string, w: number, h: number): Boxes {
  const b = boxes[id];
  return compact(
    { ...boxes, [id]: { ...b, w: clamp(w, minW, COLUMNS - b.x), h: clamp(h, minH, maxH) } },
    id,
  );
}

/** Arranges cards evenly into 2 or 3 columns while keeping each card's height. */
export function arrangeColumns(ids: string[], columns: 2 | 3, current: Boxes): Boxes {
  const colW = Math.floor(COLUMNS / columns);
  const colBottom = new Array<number>(columns).fill(0);
  const out: Boxes = {};
  for (const id of ids) {
    let bestCol = 0;
    for (let c = 1; c < columns; c++) {
      if (colBottom[c] < colBottom[bestCol]) bestCol = c;
    }
    const h = clamp(current[id]?.h ?? newH, minH, maxH);
    const y = colBottom[bestCol];
    out[id] = { x: bestCol * colW, y, w: colW, h };
    colBottom[bestCol] = y + h;
  }
  return compact(out);
}

/** Reads saved boxes. Bad JSON gives none; a box that does not fit is dropped. */
export function parseLayouts(raw: string | null): SavedBoxes {
  if (raw === null) return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return {};
  const out: SavedBoxes = {};
  for (const [id, b] of Object.entries(data)) {
    if (!fits(b)) continue;
    const box = { x: b.x, y: b.y, w: b.w, h: b.h };
    if (!("page" in b)) out[id] = box;
    else if (typeof b.page === "string" && b.page !== "") out[id] = { ...box, page: b.page };
  }
  return out;
}

const keyPrefix = "metamong.canvasLayout.";

/** Returns the boxes the user saved for a session, or none if storage fails. */
export function readLayouts(sessionId: string): SavedBoxes {
  try {
    return parseLayouts(localStorage.getItem(keyPrefix + sessionId));
  } catch {
    return {};
  }
}

/** Saves the boxes of a session. Without storage they last for this run only. */
export function writeLayouts(sessionId: string, boxes: SavedBoxes): void {
  try {
    localStorage.setItem(keyPrefix + sessionId, JSON.stringify(boxes));
  } catch {
    // The canvas keeps its boxes in memory.
  }
}

/** Removes the saved boxes of a closed session. */
export function clearLayouts(sessionId: string): void {
  try {
    localStorage.removeItem(keyPrefix + sessionId);
  } catch {
    // Nothing more to do; a later session has another id.
  }
}

function fits(b: unknown): b is Layout {
  if (typeof b !== "object" || b === null) return false;
  const { x, y, w, h } = b as Record<string, unknown>;
  if (![x, y, w, h].every(Number.isInteger)) return false;
  const l = { x, y, w, h } as Layout;
  return l.x >= 0 && l.y >= 0 && l.w >= minW && l.x + l.w <= COLUMNS && l.h >= minH && l.h <= maxH;
}

function hit(b: Layout, others: Layout[]): Layout | undefined {
  return others.find(
    (o) => b.x < o.x + o.w && o.x < b.x + b.w && b.y < o.y + o.h && o.y < b.y + b.h,
  );
}

function bottom(boxes: Boxes): number {
  return Math.max(0, ...Object.values(boxes).map((b) => b.y + b.h));
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}
