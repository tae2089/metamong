import { msg, str } from "@lit/localize";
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
  type SavedBoxes,
} from "../lib/canvas-layout";
import {
  FormSendState,
  type CardAPIAction,
  type CardAPIState,
  type CardGrab,
  type GrabMode,
} from "./metamong-surface-card";
import { controls } from "../lib/styles";
import {
  confirmCanvasDelete,
  deleteCanvasCard,
  deleteCanvasPage,
  deleteCanvasPanel,
  listSurfaces,
  onInputClosed,
  onSurfaceChanged,
  runCanvasAPI,
  undoCanvasDelete,
  type InputClose,
  type SessionStatus,
  type Surface,
  type SurfaceReference,
} from "../lib/wails";
import { errorText } from "../lib/errors";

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

function comparePageNames(a: string, b: string): number {
  const left = [...a];
  const right = [...b];
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const diff = (left[i].codePointAt(0) ?? 0) - (right[i].codePointAt(0) ?? 0);
    if (diff !== 0) return diff;
  }
  return left.length - right.length;
}

/** The name shown for a page; the unnamed page is the default one. */
function pageLabel(page: string): string {
  return page || msg("Default");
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
    activePage: { state: true },
    panelId: { state: true },
    sessionStatus: { attribute: false },
    deleting: { state: true },
    deleteError: { state: true },
  };

  /** The session whose surfaces this canvas shows. Set before connecting. */
  declare sessionId: string;
  declare surfaces: Surface[];
  declare loadState: LoadState;
  /** Box of each card on the grid. */
  declare boxes: Boxes;
  /** The canvas is too narrow for the grid (spec §4.9). */
  declare narrow: boolean;
  declare activePage: string;
  declare panelId: string | undefined;
  declare sessionStatus: SessionStatus | undefined;
  declare deleting: boolean;
  declare deleteError: string;
  private deleted = new Map<string, number>();
  /** Boxes the user set in this session; they win over any other box. */
  private saved: SavedBoxes = {};
  private pages = new Map<string, Surface[]>();
  private pageBoxes = new Map<string, Boxes>();
  private unread = new Set<string>();
  private apiStates = new Map<string, CardAPIState & { revision: number }>();
  private actionHistory: Array<{ title: string; action: string; at: Date }> = [];
  private undoLayouts: SavedBoxes | undefined;
  private pickedPage = false;
  private formStates = new Map<string, { revision: number; state: FormSendState }>();
  private focusBeforePanel?: HTMLElement;
  private drag?: Drag;
  private resizeObserver?: ResizeObserver;
  private unsubscribe?: () => void;
  private unsubscribeClosed?: () => void;
  /** The last input:closed per surface id. */
  private closes = new Map<string, InputClose>();

  static override styles = [
    controls,
    css`
      :host {
        display: grid;
        grid-template-rows: minmax(0, 1fr);
        position: relative;
        overflow: hidden;
      }
      .viewport {
        padding: ${padding}px;
        overflow: auto;
        isolation: isolate;
      }
      .tabs,
      .input-request {
        display: flex;
        gap: 8px;
        align-items: center;
        margin-bottom: 12px;
      }
      .tabs {
        overflow-x: auto;
      }
      .canvas-toolbar {
        display: flex;
        align-items: center;
        gap: 8px;
        height: 44px;
        box-sizing: border-box;
        margin: -${padding}px -${padding}px 12px;
        padding: 0 ${padding}px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      }
      .canvas-toolbar .tabs {
        min-width: 0;
        margin-bottom: 0;
      }
      .canvas-menu {
        position: relative;
        flex: none;
        margin-inline-start: auto;
      }
      .panel-management {
        position: absolute;
        inset-block-start: calc(100% + 4px);
        inset-inline-end: 0;
        z-index: 1;
        width: max-content;
        min-width: 9rem;
        max-width: 16rem;
        max-height: 50vh;
        overflow: auto;
        padding: 6px;
        border: 1px solid var(--mm-border-strong);
        border-radius: 6px;
        background: var(--mm-surface);
      }
      .panel-management summary {
        padding: 4px 8px;
        cursor: pointer;
      }
      .panel-management button {
        display: block;
        width: 100%;
        overflow-wrap: anywhere;
        text-align: start;
      }
      .tabs button {
        white-space: nowrap;
      }
      .page-tab {
        display: flex;
        flex: none;
        align-items: center;
        border: 1px solid transparent;
        border-radius: 6px;
      }
      .page-tab.active {
        border-color: var(--mm-accent);
      }
      .page-tab .icon {
        margin-inline-end: 2px;
        font-size: 16px;
      }
      .page-tab .icon:disabled {
        opacity: 0.45;
        cursor: default;
      }
      .unread {
        display: inline-block;
        margin-left: 6px;
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--mm-accent);
      }
      .input-request {
        justify-content: space-between;
      }
      .card-actions {
        position: relative;
      }
      :is(.card-actions, .canvas-menu) > summary {
        display: grid;
        place-items: center;
        width: 26px;
        height: 26px;
        border-radius: 6px;
        color: var(--mm-muted);
        cursor: pointer;
        list-style: none;
      }
      :is(.card-actions, .canvas-menu) > summary::-webkit-details-marker {
        display: none;
      }
      :is(.card-actions, .canvas-menu) > summary:hover,
      :is(.card-actions, .canvas-menu)[open] > summary {
        background: var(--mm-raised);
        color: var(--mm-text);
      }
      :is(.card-actions, .canvas-menu) > summary:focus-visible {
        outline: 2px solid var(--mm-accent);
        outline-offset: 1px;
      }
      .card-actions button {
        position: absolute;
        inset-block-start: calc(100% + 4px);
        inset-inline-end: 0;
        z-index: 1;
        white-space: nowrap;
        border-color: var(--mm-border-strong);
        background: var(--mm-surface);
        color: var(--mm-danger);
      }
      .card-actions button:disabled {
        color: var(--mm-muted);
        cursor: default;
      }
      .overlay {
        position: absolute;
        inset: 0;
        display: flex;
        justify-content: flex-end;
      }
      button.shade {
        position: absolute;
        inset: 0;
        width: 100%;
        border: 0;
        border-radius: 0;
        background: color-mix(in srgb, var(--mm-pane) 35%, black 30%);
      }
      .panel {
        position: relative;
        display: flex;
        flex-direction: column;
        width: clamp(320px, 50%, 100%);
        max-width: 100%;
        background: var(--mm-pane);
      }
      .panel metamong-surface-card {
        flex: 1;
      }
      .panel-placeholder {
        padding: ${padding}px;
      }
      .panel-placeholder .panel-close {
        display: block;
        margin: 0 0 12px auto;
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
    `,
  ];

  constructor() {
    super();
    this.sessionId = "";
    this.surfaces = [];
    this.loadState = "loading";
    this.boxes = {};
    this.narrow = false;
    this.activePage = "";
    this.deleting = false;
    this.deleteError = "";
  }

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("keydown", this.onPanelKey, true);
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
    window.removeEventListener("keydown", this.onPanelKey, true);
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
    if (changed.has("sessionId")) {
      this.actionHistory = [];
      this.undoLayouts = undefined;
    }
    if (
      changed.has("sessionStatus") &&
      (this.sessionStatus === "exited" || this.sessionStatus === "closed")
    ) {
      this.apiStates.clear();
    }
    if (changed.has("surfaces")) {
      const waiting = this.surfaces
        .filter((surface) => surface.input === "waiting")
        .map(({ id, title }) => ({ id, title: title || id }));
      this.dispatchEvent(new CustomEvent<WaitingForm[]>("waiting-forms", { detail: waiting }));
      const current = new Map(this.surfaces.map((s) => [s.id, s.revision]));
      for (const [id, api] of this.apiStates) {
        if (current.get(id) !== api.revision) this.apiStates.delete(id);
      }
      const states = new Map<string, { revision: number; state: FormSendState }>();
      for (const surface of this.surfaces) {
        if (surface.input !== "waiting") continue;
        const previous = this.formStates.get(surface.id);
        states.set(
          surface.id,
          previous?.revision === surface.revision
            ? previous
            : { revision: surface.revision, state: new FormSendState() },
        );
      }
      this.formStates = states;
      this.updatePages();
    }
    if (changed.has("surfaces") || changed.has("activePage")) {
      this.boxes =
        this.drag === undefined
          ? (this.pageBoxes.get(this.activePage) ?? {})
          : this.dragged(this.drag);
    }
  }

  private updatePages() {
    const pages = new Map<string, Surface[]>();
    let savedChanged = false;
    for (const surface of this.surfaces) {
      if (
        Object.hasOwn(this.saved, surface.id) &&
        (surface.display === "panel" || this.saved[surface.id].page !== surface.page)
      ) {
        Reflect.deleteProperty(this.saved, surface.id);
        savedChanged = true;
      }
      if (surface.display === "panel") continue;
      const page = surface.page ?? "";
      const cards = pages.get(page);
      if (cards === undefined) pages.set(page, [surface]);
      else cards.push(surface);
    }
    if (savedChanged) writeLayouts(this.sessionId, this.saved);

    const sorted = [...pages.keys()].sort(comparePageNames);
    if (!pages.has(this.activePage)) this.selectPage(sorted[0] ?? "");
    if (
      this.drag !== undefined &&
      !pages.get(this.activePage)?.some((s) => s.id === this.drag?.id)
    ) {
      this.endDrag();
    }
    this.unread.delete(this.activePage);
    for (const page of this.unread) {
      if (!pages.has(page)) this.unread.delete(page);
    }
    this.pages = new Map(sorted.map((page) => [page, pages.get(page) ?? []]));
    const layouts = new Map<string, Boxes>();
    for (const [page, cards] of this.pages) {
      const drag = page === this.activePage ? this.drag : undefined;
      const current = drag?.start ?? this.pageBoxes.get(page) ?? {};
      const boxes = arrange(cards, this.saved, current);
      layouts.set(page, boxes);
      if (drag !== undefined) drag.start = boxes;
    }
    this.pageBoxes = layouts;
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
    this.pageBoxes.set(this.activePage, boxes);
    if (JSON.stringify(boxes) === JSON.stringify(compact(d.start))) return;
    const page = this.activePage;
    for (const [id, box] of Object.entries(boxes)) {
      this.saved[id] = page === "" ? box : { ...box, page };
    }
    writeLayouts(this.sessionId, this.saved);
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
    if (this.loadState === "loading" && !this.pickedPage) this.selectPage("");
    // The list keeps store order. Surfaces that only arrived by event go after it.
    const seen = new Map(this.surfaces.map((s) => [s.id, s]));
    const ids = new Set(list.map((s) => s.id));
    this.surfaces = [
      ...list.map((s) => newer(this.ended(s), seen.get(s.id))),
      ...this.surfaces.filter((s) => !ids.has(s.id)),
    ].filter((s) => s.revision > (this.deleted.get(s.id) ?? 0));
    this.loadState = "ready";
  }

  private apply(received: Surface) {
    if (received.revision <= (this.deleted.get(received.id) ?? 0)) return;
    const s = this.ended(received);
    const i = this.surfaces.findIndex((x) => x.id === s.id);
    if (i !== -1 && newer(this.surfaces[i], s) !== s) return;
    const previous = this.surfaces[i];
    if (
      previous !== undefined &&
      previous.display !== "panel" &&
      (s.display === "panel" || previous.page !== s.page)
    ) {
      const oldPage = previous.page ?? "";
      if (oldPage === this.activePage && this.drag?.id === s.id) this.endDrag();
      const boxes = this.pageBoxes.get(oldPage);
      if (boxes !== undefined) Reflect.deleteProperty(boxes, s.id);
      if (Object.hasOwn(this.saved, s.id)) {
        Reflect.deleteProperty(this.saved, s.id);
        writeLayouts(this.sessionId, this.saved);
      }
    }
    const page = s.page ?? "";
    if (s.display !== "panel" && page !== this.activePage) this.unread.add(page);
    this.surfaces = i === -1 ? [...this.surfaces, s] : this.surfaces.with(i, s);
  }

  private close(c: InputClose) {
    this.closes.set(c.surface_id, c);
    const i = this.surfaces.findIndex((x) => x.id === c.surface_id);
    if (i === -1) return;
    const s = this.ended(this.surfaces[i]);
    if (s !== this.surfaces[i]) {
      this.surfaces = this.surfaces.with(i, s);
      if (c.status === "submitted") this.recordAction(s, msg("Form submitted"));
    }
  }

  private recordAction(surface: Surface, action: string) {
    this.actionHistory.push({ title: surface.title || surface.id, action, at: new Date() });
    this.requestUpdate();
  }

  /** Applies a remembered close to a waiting form of the same revision. */
  private ended(s: Surface): Surface {
    const c = this.closes.get(s.id);
    if (s.input !== "waiting" || c === undefined || c.revision !== s.revision) return s;
    return { ...s, input: c.status };
  }

  private selectPage(page: string, picked = false) {
    if (picked) this.pickedPage = true;
    if (page !== this.activePage) this.endDrag();
    this.activePage = page;
    this.unread.delete(page);
  }

  private async goToForm(surface: Surface) {
    if (surface.display === "panel") {
      await this.openPanel(surface.id);
      return;
    }
    this.selectPage(surface.page ?? "", true);
    await this.updateComplete;
    const cards = this.renderRoot.querySelectorAll<HTMLElementTagNameMap["metamong-surface-card"]>(
      ".grid metamong-surface-card",
    );
    for (const form of cards) {
      if (form.surface.id === surface.id) {
        form.tabIndex = -1;
        form.focus({ preventScroll: true });
        form.scrollIntoView?.({ block: "nearest" });
        break;
      }
    }
  }

  async revealWaitingForm(id: string) {
    const surface = this.surfaces.find((entry) => entry.id === id && entry.input === "waiting");
    if (surface) await this.goToForm(surface);
  }

  private onPanelOpen = (e: CustomEvent<string>) => this.openPanel(e.detail);

  private async openPanel(id: string) {
    if (this.panelId === undefined) {
      let focused = this.shadowRoot?.activeElement;
      while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
      if (focused instanceof HTMLElement) this.focusBeforePanel = focused;
    }
    this.panelId = id;
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLButtonElement>(".panel-close")?.focus();
  }

  private closePanel = async () => {
    this.panelId = undefined;
    const focused = this.focusBeforePanel;
    this.focusBeforePanel = undefined;
    await this.updateComplete;
    focused?.focus();
  };

  private deletePage = () => {
    const page = this.activePage;
    const cards = this.pages.get(page);
    if (!cards || cards.length === 0 || cards.some((card) => card.input === "waiting")) return;
    const references = cards.map(({ id, revision }) => ({ id, revision }));
    void this.deleteSelection(
      msg("Delete page"),
      msg(str`Delete the page ‘${pageLabel(page)}’ and its ${cards.length} cards?`),
      references,
      () => deleteCanvasPage(this.sessionId, page, references),
    );
  };

  private deleteCard(card: Surface) {
    const reference = { id: card.id, revision: card.revision };
    return this.deleteSelection(
      msg("Delete card"),
      msg(str`Delete the card ‘${card.title || card.id}’?`),
      [reference],
      () => deleteCanvasCard(this.sessionId, reference),
    );
  }

  private closeCardActions(actions: HTMLDetailsElement) {
    actions.open = false;
    actions.querySelector("summary")?.focus();
  }

  private deletePanel(panel: Surface) {
    const reference = { id: panel.id, revision: panel.revision };
    return this.deleteSelection(
      msg("Delete panel"),
      msg(str`Delete the panel ‘${panel.title || panel.id}’?`),
      [reference],
      () => deleteCanvasPanel(this.sessionId, reference),
    );
  }

  private async deleteSelection(
    title: string,
    message: string,
    references: SurfaceReference[],
    remove: () => Promise<void>,
  ) {
    if (this.deleting) return;
    this.deleting = true;
    this.deleteError = "";
    try {
      if (!(await confirmCanvasDelete(title, message))) return;
      await remove();
      this.undoLayouts = {};
      for (const { id, revision } of references) {
        if (Object.hasOwn(this.saved, id)) this.undoLayouts[id] = this.saved[id];
        this.deleted.set(id, Math.max(revision, this.deleted.get(id) ?? 0));
        Reflect.deleteProperty(this.saved, id);
        for (const boxes of this.pageBoxes.values()) Reflect.deleteProperty(boxes, id);
      }
      writeLayouts(this.sessionId, this.saved);
      this.surfaces = this.surfaces.filter((s) => s.revision > (this.deleted.get(s.id) ?? 0));
      if (
        references.some((s) => s.id === this.panelId) &&
        !this.surfaces.some((s) => s.id === this.panelId)
      )
        void this.closePanel();
    } catch (error) {
      this.deleteError = errorText(error, msg("Could not delete the screen."));
    } finally {
      this.deleting = false;
    }
  }

  private undoDelete = async () => {
    const layouts = this.undoLayouts;
    if (!layouts || this.deleting) return;
    this.deleting = true;
    this.deleteError = "";
    try {
      const restored = await undoCanvasDelete(this.sessionId);
      Object.assign(this.saved, layouts);
      writeLayouts(this.sessionId, this.saved);
      for (const s of restored) this.apply(s);
      const card = restored.find((s) => s.display !== "panel");
      if (card) {
        await this.updateComplete;
        this.selectPage(card.page ?? "", true);
      }
    } catch (error) {
      this.deleteError = errorText(error, msg("Could not restore the screen."));
    } finally {
      this.undoLayouts = undefined;
      this.deleting = false;
    }
  };

  private async onCanvasAPI(event: CustomEvent<CardAPIAction>, surface: Surface) {
    const previous = this.apiStates.get(surface.id);
    if (previous?.pending) return;
    const state: CardAPIState & { revision: number } = {
      revision: surface.revision,
      pending: true,
      error: "",
      results: previous?.results ?? new Map<string, unknown>(),
      lastSuccess: previous?.lastSuccess,
    };
    this.apiStates.set(surface.id, state);
    this.requestUpdate();
    try {
      const result = await runCanvasAPI({
        session_id: this.sessionId,
        surface_id: surface.id,
        revision: surface.revision,
        ...event.detail,
      });
      if (!this.isConnected || this.apiStates.get(surface.id) !== state) return;
      if (this.sessionStatus === "exited" || this.sessionStatus === "closed") return;
      state.results = new Map(state.results).set(event.detail.operation, result);
      state.lastSuccess = new Date();
      this.recordAction(surface, msg("API call succeeded"));
    } catch (error) {
      state.error = errorText(error, msg("The API call failed."));
      state.retry = event.detail;
    } finally {
      if (this.isConnected && this.apiStates.get(surface.id) === state) {
        this.apiStates.set(surface.id, { ...state, pending: false });
        this.requestUpdate();
      }
    }
  }

  private onPanelKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || this.panelId === undefined || this.getClientRects().length === 0) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    void this.closePanel();
  };

  override render() {
    return html`
      <div class="viewport" ?inert=${this.panelId !== undefined}>
        ${this.renderStatus()} ${this.renderToolbar()} ${this.renderInputRequests()}
        ${this.renderActionHistory()}
        ${
          this.undoLayouts
            ? html`<button type="button" ?disabled=${this.deleting} @click=${this.undoDelete}>
                ${msg("Undo delete")}
              </button>`
            : null
        }
        ${this.panelId === undefined && this.deleteError ? html`<p class="error" role="alert">${this.deleteError}</p>` : null}
        ${repeat(
          this.pages,
          ([page]) => page,
          ([page, cards]) => this.renderPage(page, cards),
        )}
      </div>
      ${this.renderPanel()}
    `;
  }

  private renderTabs() {
    if (this.pages.size === 0) return null;
    return html`<div class="tabs" role="tablist" aria-label=${msg("Canvas pages")}>
      ${repeat(
        this.pages,
        ([page]) => page,
        ([page, cards]) => {
          const active = page === this.activePage;
          const label = pageLabel(page);
          const waiting = cards.some((card) => card.input === "waiting");
          return html`
            <div class=${active ? "page-tab active" : "page-tab"} role="presentation">
              <button
                type="button"
                role="tab"
                aria-selected=${active}
                @click=${() => this.selectPage(page, true)}
              >
                ${label}
                ${this.unread.has(page) ? html`<span class="unread" role="img" aria-label=${msg("New changes")}></span>` : null}
              </button>
              ${
                active
                  ? html`<button
                      type="button"
                      class="icon"
                      aria-label=${msg(str`Delete page: ${label}`)}
                      title=${waiting ? msg("Submit or cancel the waiting form first") : msg("Delete page")}
                      ?disabled=${this.deleting || waiting}
                      @click=${this.deletePage}
                    >
                      <span aria-hidden="true">×</span>
                    </button>`
                  : null
              }
            </div>
          `;
        },
      )}
    </div>`;
  }

  private renderToolbar() {
    const panels = this.surfaces.filter((s) => s.display === "panel");
    if (this.pages.size === 0 && panels.length === 0) return null;
    return html`<div class="canvas-toolbar">
      ${this.renderTabs()}
      ${
        panels.length
          ? html`<details class="canvas-menu">
              <summary aria-label=${msg("Canvas menu")}>⋯</summary>
              <details class="panel-management">
                <summary>${msg("Manage panels")}</summary>
                ${panels.map(
                  (panel) =>
                    html`<button type="button" @click=${() => this.openPanel(panel.id)}>
                      ${panel.title || panel.id}
                    </button>`,
                )}
              </details>
            </details>`
          : null
      }
    </div>`;
  }

  private renderInputRequests() {
    const waiting = this.surfaces.filter((s) => s.input === "waiting");
    if (!waiting.length) return null;
    return html`
      <div role="status">${msg(str`${waiting.length} waiting for a response`)}</div>
      ${waiting.map(
        (s) =>
          html`<div class="input-request">
            <span>${msg(str`Input request · ${s.title || s.id}`)}</span>
            <button type="button" @click=${() => this.goToForm(s)}>
              ${s.display !== "panel" && (s.page ?? "") === this.activePage ? msg("Show form") : msg("Go to form")}
            </button>
          </div>`,
      )}
    `;
  }

  private renderActionHistory() {
    if (this.actionHistory.length === 0) return null;
    return html`<details>
      <summary>${msg("Action history")}</summary>
      <ol>
        ${this.actionHistory.map(
          ({ title, action, at }) => html`
            <li>
              <time datetime=${at.toISOString()}>${at.toLocaleTimeString()}</time> · ${title} ·
              ${action}
            </li>
          `,
        )}
      </ol>
    </details>`;
  }

  private renderPage(page: string, cards: Surface[]) {
    const boxes = page === this.activePage ? this.boxes : (this.pageBoxes.get(page) ?? {});
    // In a narrow canvas cards stack in box order; the DOM order stays.
    const order = Object.keys(boxes).sort(
      (a, b) => boxes[a].y - boxes[b].y || boxes[a].x - boxes[b].x,
    );
    return html`
      <section role="tabpanel" aria-label=${pageLabel(page)} ?hidden=${page !== this.activePage}>
        <div class="grid">
          ${repeat(
            cards,
            (s) => s.id,
            (s) =>
              html`<metamong-surface-card
                style=${styleMap(this.placement(s.id, boxes, order))}
                .sessionId=${this.sessionId}
                .sessionStatus=${this.sessionStatus}
                .surface=${s}
                .apiState=${this.apiStates.get(s.id)}
                .movable=${!this.narrow}
                .formSendState=${this.formStates.get(s.id)?.state}
                @card-grab=${(e: CustomEvent<CardGrab>) => this.onGrab(e, s.id)}
                @panel-open=${this.onPanelOpen}
                @canvas-api=${(e: CustomEvent<CardAPIAction>) => this.onCanvasAPI(e, s)}
                @agent-draft-copied=${() => this.recordAction(s, msg("Draft copied"))}
              >
                <details
                  class="card-actions"
                  slot="header-actions"
                  @pointerdown=${(event: PointerEvent) => event.stopPropagation()}
                  @keydown=${(event: KeyboardEvent) => {
                    const actions = event.currentTarget;
                    if (
                      event.key === "Escape" &&
                      actions instanceof HTMLDetailsElement &&
                      actions.open
                    ) {
                      event.stopPropagation();
                      this.closeCardActions(actions);
                    }
                  }}
                >
                  <summary aria-label=${msg(str`Card menu: ${s.title || s.id}`)}>⋯</summary>
                  <button
                    type="button"
                    @click=${(event: MouseEvent) => {
                      const actions = (event.currentTarget as HTMLButtonElement).closest("details");
                      if (actions) this.closeCardActions(actions);
                      this.dispatchEvent(
                        new CustomEvent("promote-mod", {
                          detail: {
                            sessionId: this.sessionId,
                            surfaceId: s.id,
                            title: s.title || s.id,
                          },
                          bubbles: true,
                          composed: true,
                        }),
                      );
                    }}
                  >
                    ${msg("Save as Mod")}
                  </button>
                  <button
                    type="button"
                    aria-label=${msg(str`Delete card: ${s.title || s.id}`)}
                    ?disabled=${this.deleting || s.input === "waiting"}
                    @click=${(event: MouseEvent) => {
                      const actions = (event.currentTarget as HTMLButtonElement).closest("details");
                      if (actions) this.closeCardActions(actions);
                      void this.deleteCard(s);
                    }}
                  >
                    ${msg("Delete card")}
                  </button>
                </details>
              </metamong-surface-card>`,
          )}
        </div>
      </section>
    `;
  }

  private renderPanel() {
    if (this.panelId === undefined) return null;
    const target = this.surfaces.find((s) => s.id === this.panelId);
    const close = html`<button
      type="button"
      class="panel-close"
      slot="header-actions"
      aria-label=${msg("Close panel")}
      @click=${this.closePanel}
    >
      ×
    </button>`;
    return html`<div class="overlay">
      <button
        type="button"
        class="shade"
        tabindex="-1"
        aria-label=${msg("Outside the panel")}
        @click=${this.closePanel}
      ></button>
      <div class="panel" role="dialog" aria-label=${target?.title || this.panelId}>
        ${this.deleteError ? html`<p class="error" role="alert">${this.deleteError}</p>` : null}
        ${
          target === undefined
            ? html`<div class="panel-placeholder">
                ${close}
                <p>
                  ${this.deleted.has(this.panelId) ? msg("No screen was drawn in advance") : msg("This screen is not drawn yet")}
                </p>
              </div>`
            : repeat(
                [target],
                (s) => s.id,
                (s) =>
                  html`<metamong-surface-card
                    .sessionId=${this.sessionId}
                    .sessionStatus=${this.sessionStatus}
                    .surface=${s}
                    .apiState=${this.apiStates.get(s.id)}
                    .movable=${false}
                    .formSendState=${this.formStates.get(s.id)?.state}
                    @panel-open=${this.onPanelOpen}
                    @canvas-api=${(e: CustomEvent<CardAPIAction>) => this.onCanvasAPI(e, s)}
                    @agent-draft-copied=${() => this.recordAction(s, msg("Draft copied"))}
                  >
                    ${
                      s.display === "panel"
                        ? html`<button
                            type="button"
                            slot="header-actions"
                            ?disabled=${this.deleting}
                            @click=${() => this.deletePanel(s)}
                          >
                            ${msg("Delete panel")}
                          </button>`
                        : null
                    }
                    ${close}</metamong-surface-card
                  >`,
              )
        }
      </div>
    </div>`;
  }

  private placement(id: string, boxes: Boxes, order: string[]): Record<string, string> {
    const b = boxes[id];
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

export type WaitingForm = { id: string; title: string };

declare global {
  interface HTMLElementTagNameMap {
    "metamong-canvas": MetamongCanvas;
  }
}
