import { msg, str } from "@lit/localize";
import { LitElement, css, html, type PropertyValues } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { styleMap } from "lit/directives/style-map.js";
import {
  downloadExportedContent,
  exportSurfaceContent,
  formatCardReference,
  safeFilename,
} from "../lib/card-export";
import {
  buildDashboardHtmlReport,
  deleteDashboardSnapshot,
  readDashboardSnapshots,
  saveDashboardSnapshot,
  type DashboardSnapshot,
} from "../lib/dashboard-snapshots";
import {
  deleteDashboardTemplate,
  formatTemplatePrompt,
  readDashboardTemplates,
  saveDashboardTemplate,
  type DashboardTemplate,
} from "../lib/dashboard-templates";
import {
  COLUMNS,
  arrange,
  arrangeColumns,
  compact,
  moveBox,
  readLayouts,
  resizeBox,
  writeLayouts,
  type Boxes,
  type SavedBoxes,
} from "../lib/canvas-layout";
import { matchesSearch } from "../lib/hangul-search";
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
  copyCanvasRequest,
  deleteCanvasCard,
  deleteCanvasPage,
  deleteCanvasPanel,
  listSurfaces,
  onInputClosed,
  onSurfaceChanged,
  restoreCanvasSnapshot,
  runCanvasAPI,
  undoCanvasDelete,
  upsertCanvasSurface,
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

interface CanvasPrefs {
  locked?: boolean;
  collapsed?: string[];
  cardTitles?: Record<string, string>;
  pageTitles?: Record<string, string>;
  cardPages?: Record<string, string>;
  pageOrder?: string[];
  refreshIntervalSec?: number;
}

function prefsKey(sessionId: string): string {
  return `metamong.canvasPrefs.${sessionId}`;
}

function readCanvasPrefs(sessionId: string): CanvasPrefs {
  if (!sessionId) return {};
  try {
    const raw = localStorage.getItem(prefsKey(sessionId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as CanvasPrefs) : {};
  } catch {
    return {};
  }
}

function writeCanvasPrefs(sessionId: string, prefs: CanvasPrefs): void {
  if (!sessionId) return;
  try {
    localStorage.setItem(prefsKey(sessionId), JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

export interface AskAboutCardDetail {
  surface: Surface;
  displayTitle: string;
  reference: string;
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
    layoutLocked: { state: true },
    cardQuery: { state: true },
    kindFilter: { state: true },
    recentlyUpdated: { state: true },
    highlightedCardId: { state: true },
    focusedCardId: { state: true },
    collapsedCards: { state: true },
    cardTitles: { state: true },
    pageTitles: { state: true },
    cardPages: { state: true },
    pageOrder: { state: true },
    renamingCardId: { state: true },
    renamingCardTitle: { state: true },
    renamingPage: { state: true },
    renamingPageTitle: { state: true },
    movingCardId: { state: true },
    movingCardPage: { state: true },
    savingTemplate: { state: true },
    templateName: { state: true },
    templates: { state: true },
    savingSnapshot: { state: true },
    snapshotName: { state: true },
    snapshots: { state: true },
    addingCard: { state: true },
    newCardKind: { state: true },
    newCardTitle: { state: true },
    newCardBody: { state: true },
    refreshIntervalSec: { state: true },
    lastRefreshAt: { state: true },
    presentationMode: { state: true },
    canvasToast: { state: true },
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
  declare layoutLocked: boolean;
  declare cardQuery: string;
  declare kindFilter: string;
  declare recentlyUpdated: string[];
  declare highlightedCardId: string;
  declare focusedCardId: string | undefined;
  declare collapsedCards: string[];
  declare cardTitles: Record<string, string>;
  declare pageTitles: Record<string, string>;
  declare cardPages: Record<string, string>;
  declare pageOrder: string[];
  declare renamingCardId: string;
  declare renamingCardTitle: string;
  declare renamingPage: string | undefined;
  declare renamingPageTitle: string;
  declare movingCardId: string;
  declare movingCardPage: string;
  declare savingTemplate: boolean;
  declare templateName: string;
  declare templates: DashboardTemplate[];
  declare savingSnapshot: boolean;
  declare snapshotName: string;
  declare snapshots: DashboardSnapshot[];
  declare addingCard: boolean;
  declare newCardKind: "markdown" | "checklist" | "section";
  declare newCardTitle: string;
  declare newCardBody: string;
  declare refreshIntervalSec: number;
  declare lastRefreshAt: string;
  declare presentationMode: boolean;
  declare canvasToast: string;
  private toastTimer?: ReturnType<typeof setTimeout>;
  private updatedTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private highlightTimer?: ReturnType<typeof setTimeout>;
  private refreshTimer?: ReturnType<typeof setInterval>;
  private lastAPICalls = new Map<string, CardAPIAction>();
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
      .canvas-toolbar-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex: none;
        margin-inline-start: auto;
      }
      .canvas-search {
        width: 140px;
        height: 26px;
        padding: 0 8px;
        border: 1px solid var(--mm-border-strong);
        border-radius: 6px;
        background: var(--mm-surface);
        color: var(--mm-text);
        font-size: 12px;
      }
      .canvas-search:focus {
        outline: 1px solid var(--mm-accent);
        border-color: var(--mm-accent);
      }
      .toolbar-btn,
      .lock-btn {
        height: 26px;
        padding: 0 8px;
        font-size: 12px;
        border-radius: 6px;
        border: 1px solid var(--mm-border);
        background: transparent;
        color: var(--mm-muted);
        cursor: pointer;
      }
      .toolbar-btn:hover,
      .lock-btn:hover {
        background: var(--mm-raised);
        color: var(--mm-text);
      }
      .lock-btn.locked {
        border-color: var(--mm-accent);
        background: var(--mm-accent-soft);
        color: var(--mm-text);
      }
      .canvas-menu {
        position: relative;
        flex: none;
      }
      .canvas-menu-list,
      .card-menu-list {
        position: absolute;
        inset-block-start: calc(100% + 4px);
        inset-inline-end: 0;
        z-index: 4;
        display: flex;
        flex-direction: column;
        gap: 2px;
        width: max-content;
        min-width: 10rem;
        max-width: 18rem;
        max-height: 60vh;
        overflow: auto;
        padding: 6px;
        border: 1px solid var(--mm-border-strong);
        border-radius: 8px;
        background: var(--mm-surface);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
      }
      .canvas-menu-list button,
      .card-menu-list button {
        display: block;
        width: 100%;
        padding: 6px 8px;
        border: 0;
        border-radius: 5px;
        background: transparent;
        color: var(--mm-text);
        font-size: 12px;
        text-align: start;
        white-space: nowrap;
        cursor: pointer;
      }
      .canvas-menu-list button:hover:not(:disabled),
      .card-menu-list button:hover:not(:disabled) {
        background: var(--mm-raised);
      }
      .canvas-menu-list button:disabled,
      .card-menu-list button:disabled {
        color: var(--mm-muted);
        cursor: default;
      }
      .card-menu-list button.danger {
        color: var(--mm-danger);
      }
      .menu-sep {
        height: 1px;
        margin: 4px 0;
        background: var(--mm-border);
      }
      .menu-section-title {
        padding: 4px 8px 2px;
        font-size: 11px;
        color: var(--mm-muted);
      }
      .tpl-row {
        display: flex;
        align-items: center;
        gap: 4px;
      }
      .tpl-row .tpl-apply {
        flex: 1;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .tpl-row .tpl-del {
        flex: none;
        width: auto;
        color: var(--mm-muted);
      }
      .card-hdr-btn {
        display: inline-grid;
        place-items: center;
        width: 24px;
        height: 24px;
        padding: 0;
        border: 0;
        border-radius: 5px;
        background: transparent;
        color: var(--mm-muted);
        font-size: 12px;
        cursor: pointer;
      }
      .card-hdr-btn:hover {
        background: var(--mm-raised);
        color: var(--mm-text);
      }
      .inline-bar {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-bottom: 12px;
        padding: 8px 12px;
        border: 1px solid var(--mm-border-strong);
        border-radius: 8px;
        background: var(--mm-surface);
        font-size: 12px;
      }
      .inline-bar input {
        flex: 1;
        min-width: 120px;
        padding: 4px 8px;
        border: 1px solid var(--mm-border-strong);
        border-radius: 5px;
        background: var(--mm-bg);
        color: var(--mm-text);
        font-size: 12px;
      }
      .canvas-toast {
        position: absolute;
        bottom: 14px;
        right: 16px;
        z-index: 6;
        padding: 6px 12px;
        border-radius: 6px;
        border: 1px solid var(--mm-border-strong);
        background: var(--mm-raised);
        color: var(--mm-text);
        font-size: 12px;
        box-shadow: 0 4px 16px rgba(0, 0, 0, 0.3);
      }
      .focus-overlay {
        position: absolute;
        inset: 0;
        z-index: 5;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
      }
      .focus-dialog {
        position: relative;
        z-index: 1;
        display: flex;
        flex-direction: column;
        width: min(1100px, 100%);
        height: min(820px, 100%);
        border-radius: 10px;
        overflow: hidden;
        background: var(--mm-pane);
        box-shadow: 0 18px 48px rgba(0, 0, 0, 0.5);
      }
      .focus-dialog metamong-surface-card {
        flex: 1;
      }
      .page-rename-input {
        width: 96px;
        padding: 2px 6px;
        border: 1px solid var(--mm-accent);
        border-radius: 4px;
        background: var(--mm-bg);
        color: var(--mm-text);
        font-size: 12px;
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
      .kind-filter-bar {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-bottom: 10px;
      }
      .kind-chip {
        height: 24px;
        padding: 0 9px;
        border-radius: 999px;
        border: 1px solid var(--mm-border);
        background: transparent;
        color: var(--mm-muted);
        font-size: 11px;
        cursor: pointer;
      }
      .kind-chip:hover {
        background: var(--mm-raised);
        color: var(--mm-text);
      }
      .kind-chip.active {
        border-color: var(--mm-accent);
        background: var(--mm-accent-soft);
        color: var(--mm-text);
      }
      metamong-surface-card.recently-updated {
        border-radius: 10px;
        box-shadow: 0 0 0 2px var(--mm-accent);
        transition: box-shadow 0.4s ease;
      }
      metamong-surface-card.jump-highlight {
        border-radius: 10px;
        box-shadow:
          0 0 0 2px var(--mm-accent),
          0 0 18px var(--mm-accent-soft);
      }
      .updated-badge {
        display: inline-flex;
        align-items: center;
        padding: 1px 6px;
        border-radius: 999px;
        background: var(--mm-accent-soft);
        color: var(--mm-accent);
        font-size: 10px;
        font-weight: 600;
        letter-spacing: 0.02em;
      }
      .refresh-badge {
        font-size: 11px;
        color: var(--mm-muted);
        white-space: nowrap;
      }
      .presentation-overlay {
        position: fixed;
        inset: 0;
        z-index: 80;
        display: flex;
        flex-direction: column;
        background: var(--mm-bg);
      }
      .presentation-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 20px;
        border-bottom: 1px solid var(--mm-border);
        background: var(--mm-surface);
      }
      .presentation-title {
        font-size: 15px;
        font-weight: 600;
        color: var(--mm-text);
      }
      .presentation-body {
        flex: 1;
        overflow: auto;
        padding: 20px;
      }
      .presentation-footer {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 12px;
        padding: 10px 20px;
        border-top: 1px solid var(--mm-border);
        background: var(--mm-surface);
        font-size: 12px;
        color: var(--mm-muted);
      }
      .inline-bar select,
      .inline-bar textarea {
        border: 1px solid var(--mm-border-strong);
        border-radius: 6px;
        background: var(--mm-surface);
        color: var(--mm-text);
        font-size: 12px;
        padding: 4px 8px;
      }
      @media print {
        .canvas-toolbar,
        .kind-filter-bar,
        .inline-bar,
        .canvas-toast,
        .card-hdr-btn,
        .card-actions {
          display: none !important;
        }
        .viewport {
          overflow: visible !important;
          padding: 0 !important;
        }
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
    this.layoutLocked = false;
    this.cardQuery = "";
    this.kindFilter = "";
    this.recentlyUpdated = [];
    this.highlightedCardId = "";
    this.focusedCardId = undefined;
    this.collapsedCards = [];
    this.cardTitles = {};
    this.pageTitles = {};
    this.cardPages = {};
    this.pageOrder = [];
    this.renamingCardId = "";
    this.renamingCardTitle = "";
    this.renamingPage = undefined;
    this.renamingPageTitle = "";
    this.movingCardId = "";
    this.movingCardPage = "";
    this.savingTemplate = false;
    this.templateName = "";
    this.templates = [];
    this.savingSnapshot = false;
    this.snapshotName = "";
    this.snapshots = [];
    this.addingCard = false;
    this.newCardKind = "markdown";
    this.newCardTitle = "";
    this.newCardBody = "";
    this.refreshIntervalSec = 0;
    this.lastRefreshAt = "";
    this.presentationMode = false;
    this.canvasToast = "";
  }

  private loadPrefs() {
    const prefs = readCanvasPrefs(this.sessionId);
    this.layoutLocked = Boolean(prefs.locked);
    this.collapsedCards = Array.isArray(prefs.collapsed) ? prefs.collapsed : [];
    this.cardTitles = prefs.cardTitles ?? {};
    this.pageTitles = prefs.pageTitles ?? {};
    this.cardPages = prefs.cardPages ?? {};
    this.pageOrder = Array.isArray(prefs.pageOrder) ? prefs.pageOrder : [];
    this.refreshIntervalSec =
      typeof prefs.refreshIntervalSec === "number" && prefs.refreshIntervalSec >= 0
        ? prefs.refreshIntervalSec
        : 0;
    this.templates = readDashboardTemplates();
    this.snapshots = readDashboardSnapshots();
    this.syncRefreshTimer();
  }

  private savePrefs() {
    writeCanvasPrefs(this.sessionId, {
      locked: this.layoutLocked,
      collapsed: this.collapsedCards,
      cardTitles: this.cardTitles,
      pageTitles: this.pageTitles,
      cardPages: this.cardPages,
      pageOrder: this.pageOrder,
      refreshIntervalSec: this.refreshIntervalSec,
    });
  }

  private showToast(text: string) {
    this.canvasToast = text;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.canvasToast = "";
    }, 2400);
  }

  public reloadLayouts() {
    this.saved = readLayouts(this.sessionId);
    this.updatePages();
    this.boxes = this.pageBoxes.get(this.activePage) ?? {};
  }

  public toggleLayoutLock() {
    this.layoutLocked = !this.layoutLocked;
    if (this.layoutLocked) this.endDrag();
    this.savePrefs();
    this.showToast(this.layoutLocked ? msg("Layout locked") : msg("Layout unlocked"));
  }

  public autoArrangeLayout() {
    const current = this.pageBoxes.get(this.activePage) ?? this.boxes;
    const compacted = compact(current);
    this.boxes = compacted;
    this.pageBoxes.set(this.activePage, compacted);
    const page = this.activePage;
    for (const [id, box] of Object.entries(compacted)) {
      this.saved[id] = page === "" ? box : { ...box, page };
    }
    writeLayouts(this.sessionId, this.saved);
    this.showToast(msg("Layout arranged"));
  }

  public resetLayout() {
    const cards = this.pages.get(this.activePage) ?? [];
    for (const c of cards) {
      Reflect.deleteProperty(this.saved, c.id);
    }
    writeLayouts(this.sessionId, this.saved);
    const fresh = arrange(cards, this.saved, {});
    this.pageBoxes.set(this.activePage, fresh);
    this.boxes = fresh;
    this.showToast(msg("Layout reset"));
  }

  public applyColumnPreset(columns: 2 | 3) {
    const cards = this.pages.get(this.activePage) ?? [];
    if (cards.length === 0) return;
    const current = this.pageBoxes.get(this.activePage) ?? this.boxes;
    const arranged = arrangeColumns(
      cards.map((c) => c.id),
      columns,
      current,
    );
    this.boxes = arranged;
    this.pageBoxes.set(this.activePage, arranged);
    const page = this.activePage;
    for (const [id, box] of Object.entries(arranged)) {
      this.saved[id] = page === "" ? box : { ...box, page };
    }
    writeLayouts(this.sessionId, this.saved);
    this.showToast(columns === 2 ? msg("Arranged in 2 columns") : msg("Arranged in 3 columns"));
  }

  public listCardsForPalette(): Array<{ id: string; title: string; kind: string; page: string }> {
    return this.surfaces
      .filter((s) => s.display !== "panel")
      .map((s) => ({
        id: s.id,
        title: this.displayCardTitle(s),
        kind: s.kind,
        page: this.displayPageLabel(this.effectivePage(s)),
      }));
  }

  public async jumpToCard(id: string): Promise<void> {
    const surface = this.surfaces.find((s) => s.id === id);
    if (!surface) return;
    if (surface.display === "panel") {
      await this.openPanel(surface.id);
      return;
    }
    this.cardQuery = "";
    this.kindFilter = "";
    this.selectPage(this.effectivePage(surface), true);
    this.highlightedCardId = surface.id;
    if (this.highlightTimer) clearTimeout(this.highlightTimer);
    this.highlightTimer = setTimeout(() => {
      this.highlightedCardId = "";
    }, 2200);
    await this.updateComplete;
    const card = this.findCardElement(surface.id);
    if (card) {
      card.scrollIntoView?.({ behavior: "smooth", block: "center" });
    }
  }

  private markUpdated(id: string) {
    if (!this.recentlyUpdated.includes(id)) {
      this.recentlyUpdated = [...this.recentlyUpdated, id];
    }
    const prev = this.updatedTimers.get(id);
    if (prev) clearTimeout(prev);
    this.updatedTimers.set(
      id,
      setTimeout(() => {
        this.updatedTimers.delete(id);
        this.recentlyUpdated = this.recentlyUpdated.filter((x) => x !== id);
      }, 4000),
    );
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
    this.loadPrefs();
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        this.narrow = this.getBoundingClientRect().width < narrowWidth;
      });
      this.resizeObserver.observe(this);
    }
    void this.load();
  }

  override disconnectedCallback() {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    if (this.highlightTimer) clearTimeout(this.highlightTimer);
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.refreshTimer = undefined;
    for (const t of this.updatedTimers.values()) clearTimeout(t);
    this.updatedTimers.clear();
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
      this.cardQuery = "";
      this.kindFilter = "";
      this.recentlyUpdated = [];
      this.highlightedCardId = "";
      for (const t of this.updatedTimers.values()) clearTimeout(t);
      this.updatedTimers.clear();
      if (this.highlightTimer) {
        clearTimeout(this.highlightTimer);
        this.highlightTimer = undefined;
      }
      this.focusedCardId = undefined;
      this.renamingCardId = "";
      this.renamingCardTitle = "";
      this.renamingPage = undefined;
      this.renamingPageTitle = "";
      this.movingCardId = "";
      this.movingCardPage = "";
      this.savingTemplate = false;
      this.templateName = "";
      this.savingSnapshot = false;
      this.snapshotName = "";
      this.addingCard = false;
      this.newCardTitle = "";
      this.newCardBody = "";
      this.presentationMode = false;
      this.lastAPICalls.clear();
      this.lastRefreshAt = "";
      this.canvasToast = "";
      if (this.toastTimer) {
        clearTimeout(this.toastTimer);
        this.toastTimer = undefined;
      }
      this.loadPrefs();
    }
    if (
      changed.has("sessionStatus") &&
      (this.sessionStatus === "exited" || this.sessionStatus === "closed")
    ) {
      this.apiStates.clear();
    }
    if (changed.has("surfaces") || changed.has("cardPages") || changed.has("pageOrder")) {
      if (changed.has("surfaces")) {
        if (
          this.focusedCardId !== undefined &&
          !this.surfaces.some((s) => s.id === this.focusedCardId)
        ) {
          this.focusedCardId = undefined;
        }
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
      }
      this.updatePages();
    }
    if (
      changed.has("surfaces") ||
      changed.has("activePage") ||
      changed.has("cardPages") ||
      changed.has("pageOrder")
    ) {
      this.boxes =
        this.drag === undefined
          ? (this.pageBoxes.get(this.activePage) ?? {})
          : this.dragged(this.drag);
    }
  }

  private effectivePage(surface: Surface): string {
    return Object.hasOwn(this.cardPages, surface.id)
      ? this.cardPages[surface.id]
      : (surface.page ?? "");
  }

  private displayCardTitle(surface: Surface): string {
    return this.cardTitles[surface.id] || surface.title || surface.id;
  }

  private displayPageLabel(page: string): string {
    return this.pageTitles[page] || pageLabel(page);
  }

  private updatePages() {
    const pages = new Map<string, Surface[]>();
    let savedChanged = false;
    for (const surface of this.surfaces) {
      const page = this.effectivePage(surface);
      if (
        Object.hasOwn(this.saved, surface.id) &&
        (surface.display === "panel" || (this.saved[surface.id].page ?? "") !== page)
      ) {
        Reflect.deleteProperty(this.saved, surface.id);
        savedChanged = true;
      }
      if (surface.display === "panel") continue;
      const cards = pages.get(page);
      if (cards === undefined) pages.set(page, [surface]);
      else cards.push(surface);
    }
    if (savedChanged) writeLayouts(this.sessionId, this.saved);

    const orderIndex = new Map(this.pageOrder.map((p, idx) => [p, idx]));
    const sorted = [...pages.keys()].sort((a, b) => {
      const ia = orderIndex.get(a);
      const ib = orderIndex.get(b);
      if (ia !== undefined && ib !== undefined) return ia - ib;
      if (ia !== undefined) return -1;
      if (ib !== undefined) return 1;
      return comparePageNames(a, b);
    });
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
    if (this.narrow || this.layoutLocked || this.drag !== undefined || !(id in this.boxes)) return;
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
    const page = this.effectivePage(s);
    if (s.display !== "panel" && page !== this.activePage) this.unread.add(page);
    this.surfaces = i === -1 ? [...this.surfaces, s] : this.surfaces.with(i, s);
    if (this.loadState === "ready") {
      this.markUpdated(s.id);
    }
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
    this.selectPage(this.effectivePage(surface), true);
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
    const backendCardsOnPage = this.surfaces.filter(
      (s) => s.display !== "panel" && (s.page ?? "") === page,
    );
    const matchesBackendPage =
      backendCardsOnPage.length === cards.length && cards.every((c) => (c.page ?? "") === page);
    void this.deleteSelection(
      msg("Delete page"),
      msg(str`Delete the page ‘${this.displayPageLabel(page)}’ and its ${cards.length} cards?`),
      references,
      async () => {
        if (matchesBackendPage) {
          await deleteCanvasPage(this.sessionId, page, references);
        } else {
          for (const ref of references) {
            await deleteCanvasCard(this.sessionId, ref);
          }
        }
      },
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
    this.lastAPICalls.set(surface.id, event.detail);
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
    if (this.getClientRects().length === 0) return;
    if (this.presentationMode) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.presentationMode = false;
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        this.stepPresentationPage(-1);
        return;
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        this.stepPresentationPage(1);
        return;
      }
      return;
    }
    if (e.key !== "Escape") {
      return;
    }
    if (this.focusedCardId !== undefined) {
      e.preventDefault();
      e.stopPropagation();
      this.focusedCardId = undefined;
      return;
    }
    if (this.panelId !== undefined) {
      e.preventDefault();
      e.stopPropagation();
      void this.closePanel();
    }
  };

  private toggleCardCollapse(id: string) {
    if (this.collapsedCards.includes(id)) {
      this.collapsedCards = this.collapsedCards.filter((x) => x !== id);
    } else {
      this.collapsedCards = [...this.collapsedCards, id];
    }
    this.savePrefs();
  }

  private askAboutCard(surface: Surface) {
    const displayTitle = this.displayCardTitle(surface);
    const detail: AskAboutCardDetail = {
      surface,
      displayTitle,
      reference: formatCardReference(surface, displayTitle),
    };
    this.dispatchEvent(
      new CustomEvent<AskAboutCardDetail>("ask-about-card", {
        detail,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private findCardElement(id: string): HTMLElementTagNameMap["metamong-surface-card"] | undefined {
    const cards = this.renderRoot.querySelectorAll<HTMLElementTagNameMap["metamong-surface-card"]>(
      ".grid metamong-surface-card",
    );
    for (const card of cards) {
      if (card.surface?.id === id) return card;
    }
    return undefined;
  }

  private async copyCardContent(surface: Surface) {
    const svg = this.findCardElement(surface.id)?.getRenderedSvg();
    const exported = exportSurfaceContent(surface, svg);
    try {
      await copyCanvasRequest(exported.text);
      this.showToast(msg("Copied to clipboard"));
    } catch {
      this.showToast(msg("Could not copy to the clipboard."));
    }
  }

  private exportCardFile(surface: Surface) {
    const svg = this.findCardElement(surface.id)?.getRenderedSvg();
    const exported = exportSurfaceContent(surface, svg);
    downloadExportedContent(exported);
    this.showToast(msg(str`Exported ${exported.filename}`));
  }

  private startRenameCard(surface: Surface) {
    this.renamingCardId = surface.id;
    this.renamingCardTitle = this.displayCardTitle(surface);
    this.movingCardId = "";
    this.savingTemplate = false;
  }

  private commitRenameCard() {
    const id = this.renamingCardId;
    if (!id) return;
    const trimmed = this.renamingCardTitle.trim();
    const next = { ...this.cardTitles };
    if (trimmed) next[id] = trimmed;
    else Reflect.deleteProperty(next, id);
    this.cardTitles = next;
    this.renamingCardId = "";
    this.renamingCardTitle = "";
    this.savePrefs();
  }

  private startMoveCard(surface: Surface) {
    this.movingCardId = surface.id;
    this.movingCardPage = this.effectivePage(surface);
    this.renamingCardId = "";
    this.savingTemplate = false;
  }

  private commitMoveCard() {
    const id = this.movingCardId;
    if (!id) return;
    const targetPage = this.movingCardPage.trim();
    this.cardPages = { ...this.cardPages, [id]: targetPage };
    this.movingCardId = "";
    this.movingCardPage = "";
    this.savePrefs();
    this.selectPage(targetPage, true);
  }

  private startRenamePage(page: string) {
    this.renamingPage = page;
    this.renamingPageTitle = this.displayPageLabel(page);
  }

  private commitRenamePage() {
    if (this.renamingPage === undefined) return;
    const page = this.renamingPage;
    const trimmed = this.renamingPageTitle.trim();
    const next = { ...this.pageTitles };
    if (trimmed && trimmed !== pageLabel(page)) next[page] = trimmed;
    else Reflect.deleteProperty(next, page);
    this.pageTitles = next;
    this.renamingPage = undefined;
    this.renamingPageTitle = "";
    this.savePrefs();
  }

  private moveActivePage(delta: -1 | 1) {
    const keys = [...this.pages.keys()];
    const idx = keys.indexOf(this.activePage);
    if (idx === -1) return;
    const target = idx + delta;
    if (target < 0 || target >= keys.length) return;
    const next = [...keys];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    this.pageOrder = next;
    this.savePrefs();
  }

  private startSaveTemplate() {
    this.savingTemplate = true;
    this.templateName = this.displayPageLabel(this.activePage);
    this.renamingCardId = "";
    this.movingCardId = "";
  }

  private commitSaveTemplate() {
    const cards = this.pages.get(this.activePage) ?? [];
    if (cards.length === 0) {
      this.savingTemplate = false;
      return;
    }
    const boxes = this.pageBoxes.get(this.activePage) ?? this.boxes;
    saveDashboardTemplate(
      this.templateName || this.displayPageLabel(this.activePage),
      cards.map((c) => ({
        id: c.id,
        title: this.displayCardTitle(c),
        kind: c.kind,
        box: boxes[c.id],
      })),
    );
    this.templates = readDashboardTemplates();
    this.savingTemplate = false;
    this.templateName = "";
    this.showToast(msg("Template saved"));
  }

  private applyTemplate(tpl: DashboardTemplate) {
    this.dispatchEvent(
      new CustomEvent<string>("apply-dashboard-template", {
        detail: formatTemplatePrompt(tpl),
        bubbles: true,
        composed: true,
      }),
    );
    this.showToast(msg("Template inserted into chat"));
  }

  private removeTemplate(id: string) {
    deleteDashboardTemplate(id);
    this.templates = readDashboardTemplates();
  }

  private syncRefreshTimer() {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = undefined;
    }
    if (this.refreshIntervalSec > 0) {
      this.refreshTimer = setInterval(() => {
        void this.refreshAllAPICards();
      }, this.refreshIntervalSec * 1000);
    }
  }

  public setRefreshInterval(seconds: number) {
    this.refreshIntervalSec = seconds;
    this.savePrefs();
    this.syncRefreshTimer();
    this.showToast(
      seconds > 0 ? msg(str`Auto-refresh every ${seconds}s`) : msg("Auto-refresh off"),
    );
  }

  public async refreshAllAPICards(): Promise<void> {
    if (this.sessionStatus === "exited" || this.sessionStatus === "closed") return;
    const cards = this.pages.get(this.activePage) ?? [];
    let refreshed = 0;
    for (const card of cards) {
      const action = this.lastAPICalls.get(card.id);
      if (!action) continue;
      refreshed++;
      await this.onCanvasAPI(
        new CustomEvent<CardAPIAction>("canvas-api", { detail: action }),
        card,
      );
    }
    if (refreshed > 0) {
      this.lastRefreshAt = new Date().toLocaleTimeString();
    }
  }

  private startAddCard() {
    this.addingCard = true;
    this.newCardKind = "markdown";
    this.newCardTitle = "";
    this.newCardBody = "";
    this.renamingCardId = "";
    this.movingCardId = "";
    this.savingTemplate = false;
    this.savingSnapshot = false;
  }

  private async commitAddCard() {
    if (!this.sessionId) return;
    const title = this.newCardTitle.trim() || msg("Note");
    const body = this.newCardBody.trim();
    const id = `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const page = this.activePage;

    let kind: Surface["kind"] = "markdown";
    let payload: unknown;
    let layout = { x: 0, y: 0, w: 6, h: 5 };

    if (this.newCardKind === "checklist") {
      kind = "checklist";
      const lines = body
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      payload = {
        items: (lines.length > 0 ? lines : [msg("First item")]).map((text, idx) => ({
          id: `item-${idx + 1}`,
          text,
          done: false,
        })),
      };
    } else if (this.newCardKind === "section") {
      kind = "markdown";
      payload = { content: `## ${title}${body ? `\n\n${body}` : ""}` };
      layout = { x: 0, y: 0, w: 12, h: 3 };
    } else {
      payload = { content: body || msg("Write your notes here…") };
    }

    try {
      await upsertCanvasSurface(this.sessionId, {
        id,
        kind,
        title,
        page: page || undefined,
        layout,
        payload,
      });
      this.addingCard = false;
      this.newCardTitle = "";
      this.newCardBody = "";
      this.showToast(msg("Card added"));
    } catch (err) {
      this.showToast(errorText(err, msg("Could not add card.")));
    }
  }

  private async duplicateCard(surface: Surface) {
    if (!this.sessionId || surface.kind === "custom-mod" || surface.input === "waiting") return;
    const id = `${surface.id}-copy-${Math.random().toString(36).slice(2, 6)}`;
    const title = `${this.displayCardTitle(surface)} (${msg("Copy")})`;
    try {
      await upsertCanvasSurface(this.sessionId, {
        id,
        kind: surface.kind,
        title,
        page: this.effectivePage(surface) || undefined,
        display: surface.display,
        layout: surface.layout ? { ...surface.layout } : undefined,
        payload: surface.payload,
      });
      this.showToast(msg("Card duplicated"));
    } catch (err) {
      this.showToast(errorText(err, msg("Could not duplicate card.")));
    }
  }

  private startSaveSnapshot() {
    this.savingSnapshot = true;
    this.snapshotName = `${this.displayPageLabel(this.activePage)} ${new Date().toLocaleTimeString()}`;
    this.renamingCardId = "";
    this.movingCardId = "";
    this.savingTemplate = false;
    this.addingCard = false;
  }

  private commitSaveSnapshot() {
    if (this.surfaces.length === 0) {
      this.savingSnapshot = false;
      return;
    }
    const { saved } = saveDashboardSnapshot(
      this.snapshotName || this.displayPageLabel(this.activePage),
      this.surfaces,
      this.saved,
    );
    this.snapshots = readDashboardSnapshots();
    this.savingSnapshot = false;
    this.snapshotName = "";
    this.showToast(saved ? msg("Snapshot saved") : msg("Could not save snapshot (storage full)."));
  }

  private async applySnapshot(snap: DashboardSnapshot) {
    if (!this.sessionId || snap.surfaces.length === 0) return;
    const prevSaved = { ...this.saved };
    if (snap.layouts && Object.keys(snap.layouts).length > 0) {
      this.saved = { ...this.saved, ...snap.layouts };
      writeLayouts(this.sessionId, this.saved);
    }
    try {
      await restoreCanvasSnapshot(this.sessionId, snap.surfaces);
      this.updatePages();
      this.boxes = this.pageBoxes.get(this.activePage) ?? {};
      this.showToast(msg(str`Restored snapshot: ${snap.name}`));
    } catch (err) {
      this.saved = prevSaved;
      writeLayouts(this.sessionId, this.saved);
      this.showToast(errorText(err, msg("Could not restore snapshot.")));
    }
  }

  private removeSnapshot(id: string) {
    deleteDashboardSnapshot(id);
    this.snapshots = readDashboardSnapshots();
  }

  private exportPageHtml() {
    const cards = this.pages.get(this.activePage) ?? [];
    if (cards.length === 0) return;
    const title = this.displayPageLabel(this.activePage);
    const htmlReport = buildDashboardHtmlReport(
      title,
      cards.map((surface) => ({
        surface,
        displayTitle: this.displayCardTitle(surface),
        renderedSvg: this.findCardElement(surface.id)?.getRenderedSvg(),
      })),
    );
    downloadExportedContent({
      text: htmlReport,
      ext: "html",
      mime: "text/html;charset=utf-8",
      filename: safeFilename(title, "dashboard", "html"),
    });
    this.showToast(msg("Exported HTML report"));
  }

  private printDashboard() {
    window.print?.();
  }

  public togglePresentationMode() {
    if (this.pages.size === 0) return;
    this.presentationMode = !this.presentationMode;
  }

  private stepPresentationPage(delta: -1 | 1) {
    const keys = [...this.pages.keys()];
    if (keys.length < 2) return;
    const idx = keys.indexOf(this.activePage);
    const nextIdx = (idx + delta + keys.length) % keys.length;
    this.selectPage(keys[nextIdx], true);
  }

  private renderInlineEditors() {
    if (this.renamingCardId) {
      return html`
        <form
          class="inline-bar"
          @submit=${(e: Event) => {
            e.preventDefault();
            this.commitRenameCard();
          }}
        >
          <span>${msg("Rename card")}</span>
          <input
            type="text"
            aria-label=${msg("Card title")}
            .value=${this.renamingCardTitle}
            @input=${(e: Event) => {
              this.renamingCardTitle = (e.target as HTMLInputElement).value;
            }}
          />
          <button type="submit">${msg("Save")}</button>
          <button
            type="button"
            @click=${() => {
              this.renamingCardId = "";
            }}
          >
            ${msg("Cancel")}
          </button>
        </form>
      `;
    }
    if (this.movingCardId) {
      return html`
        <form
          class="inline-bar"
          @submit=${(e: Event) => {
            e.preventDefault();
            this.commitMoveCard();
          }}
        >
          <span>${msg("Move card to page")}</span>
          <input
            type="text"
            aria-label=${msg("Target page")}
            placeholder=${msg("Page name (blank for Default)")}
            .value=${this.movingCardPage}
            @input=${(e: Event) => {
              this.movingCardPage = (e.target as HTMLInputElement).value;
            }}
          />
          <button type="submit">${msg("Move")}</button>
          <button
            type="button"
            @click=${() => {
              this.movingCardId = "";
            }}
          >
            ${msg("Cancel")}
          </button>
        </form>
      `;
    }
    if (this.savingTemplate) {
      return html`
        <form
          class="inline-bar"
          @submit=${(e: Event) => {
            e.preventDefault();
            this.commitSaveTemplate();
          }}
        >
          <span>${msg("Save page as template")}</span>
          <input
            type="text"
            aria-label=${msg("Template name")}
            .value=${this.templateName}
            @input=${(e: Event) => {
              this.templateName = (e.target as HTMLInputElement).value;
            }}
          />
          <button type="submit">${msg("Save")}</button>
          <button
            type="button"
            @click=${() => {
              this.savingTemplate = false;
            }}
          >
            ${msg("Cancel")}
          </button>
        </form>
      `;
    }
    if (this.savingSnapshot) {
      return html`
        <form
          class="inline-bar"
          @submit=${(e: Event) => {
            e.preventDefault();
            this.commitSaveSnapshot();
          }}
        >
          <span>${msg("Save snapshot")}</span>
          <input
            type="text"
            aria-label=${msg("Snapshot name")}
            .value=${this.snapshotName}
            @input=${(e: Event) => {
              this.snapshotName = (e.target as HTMLInputElement).value;
            }}
          />
          <button type="submit">${msg("Save")}</button>
          <button
            type="button"
            @click=${() => {
              this.savingSnapshot = false;
            }}
          >
            ${msg("Cancel")}
          </button>
        </form>
      `;
    }
    if (this.addingCard) {
      return html`
        <form
          class="inline-bar"
          @submit=${(e: Event) => {
            e.preventDefault();
            void this.commitAddCard();
          }}
        >
          <span>${msg("Add card")}</span>
          <select
            aria-label=${msg("Card type")}
            .value=${this.newCardKind}
            @change=${(e: Event) => {
              this.newCardKind = (e.target as HTMLSelectElement).value as
                "markdown" | "checklist" | "section";
            }}
          >
            <option value="markdown">${msg("Markdown note")}</option>
            <option value="checklist">${msg("Checklist")}</option>
            <option value="section">${msg("Section header")}</option>
          </select>
          <input
            type="text"
            aria-label=${msg("Card title")}
            placeholder=${msg("Title")}
            .value=${this.newCardTitle}
            @input=${(e: Event) => {
              this.newCardTitle = (e.target as HTMLInputElement).value;
            }}
          />
          <input
            type="text"
            aria-label=${msg("Card content")}
            placeholder=${
              this.newCardKind === "checklist"
                ? msg("Items (one per line)")
                : msg("Content (optional)")
            }
            .value=${this.newCardBody}
            @input=${(e: Event) => {
              this.newCardBody = (e.target as HTMLInputElement).value;
            }}
          />
          <button type="submit">${msg("Add")}</button>
          <button
            type="button"
            @click=${() => {
              this.addingCard = false;
            }}
          >
            ${msg("Cancel")}
          </button>
        </form>
      `;
    }
    return null;
  }

  override render() {
    return html`
      <div
        class="viewport"
        ?inert=${this.panelId !== undefined || this.focusedCardId !== undefined || this.presentationMode}
      >
        ${this.renderStatus()} ${this.renderToolbar()} ${this.renderKindFilterBar()}
        ${this.renderInlineEditors()} ${this.renderInputRequests()} ${this.renderActionHistory()}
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
      ${this.renderPanel()} ${this.renderFocusModal()} ${this.renderPresentationOverlay()}
      ${this.canvasToast ? html`<div class="canvas-toast" role="status">${this.canvasToast}</div>` : null}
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
          const label = this.displayPageLabel(page);
          const waiting = cards.some((card) => card.input === "waiting");
          return html`
            <div class=${active ? "page-tab active" : "page-tab"} role="presentation">
              ${
                this.renamingPage === page
                  ? html`<input
                      class="page-rename-input"
                      type="text"
                      aria-label=${msg("Rename page")}
                      .value=${this.renamingPageTitle}
                      @input=${(e: Event) => {
                        this.renamingPageTitle = (e.target as HTMLInputElement).value;
                      }}
                      @keydown=${(e: KeyboardEvent) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          this.commitRenamePage();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          this.renamingPage = undefined;
                        }
                      }}
                      @blur=${() => this.commitRenamePage()}
                    />`
                  : html`<button
                      type="button"
                      role="tab"
                      aria-selected=${active}
                      @click=${() => this.selectPage(page, true)}
                      @dblclick=${() => this.startRenamePage(page)}
                    >
                      ${label}
                      ${this.unread.has(page) ? html`<span class="unread" role="img" aria-label=${msg("New changes")}></span>` : null}
                    </button>`
              }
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
    const activeCards = this.pages.get(this.activePage) ?? [];
    if (
      this.pages.size === 0 &&
      panels.length === 0 &&
      !this.addingCard &&
      this.snapshots.length === 0
    ) {
      return html`<div class="canvas-toolbar">
        <div class="canvas-toolbar-actions">
          <button
            type="button"
            class="toolbar-btn add-card-btn"
            aria-label=${msg("Add card")}
            title=${msg("Add note or checklist card")}
            @click=${() => this.startAddCard()}
          >
            + ${msg("Add card")}
          </button>
        </div>
      </div>`;
    }
    const pageKeys = [...this.pages.keys()];
    const activePageIdx = pageKeys.indexOf(this.activePage);
    return html`<div class="canvas-toolbar">
      ${this.renderTabs()}
      <div class="canvas-toolbar-actions">
        ${
          this.lastRefreshAt
            ? html`<span class="refresh-badge">${msg(str`Refreshed ${this.lastRefreshAt}`)}</span>`
            : null
        }
        <button
          type="button"
          class="toolbar-btn add-card-btn"
          aria-label=${msg("Add card")}
          title=${msg("Add note or checklist card")}
          @click=${() => this.startAddCard()}
        >
          +
        </button>
        ${
          activeCards.length >= 2 || this.cardQuery
            ? html`<input
                class="canvas-search"
                type="search"
                aria-label=${msg("Filter cards")}
                placeholder=${msg("Filter cards…")}
                .value=${this.cardQuery}
                @input=${(e: Event) => {
                  this.cardQuery = (e.target as HTMLInputElement).value;
                }}
              />`
            : null
        }
        ${
          activeCards.length > 0
            ? html`<button
                type="button"
                class="lock-btn ${this.layoutLocked ? "locked" : ""}"
                aria-pressed=${this.layoutLocked ? "true" : "false"}
                title=${this.layoutLocked ? msg("Unlock layout") : msg("Lock layout")}
                @click=${() => this.toggleLayoutLock()}
              >
                ${this.layoutLocked ? msg("Locked") : msg("Lock")}
              </button>`
            : null
        }
        <details class="canvas-menu">
          <summary aria-label=${msg("Canvas menu")}>⋯</summary>
          <div class="canvas-menu-list">
            ${
              activeCards.length > 0
                ? html`
                    <button
                      type="button"
                      @click=${(e: MouseEvent) => {
                        const d = (e.currentTarget as HTMLElement).closest("details");
                        if (d) d.open = false;
                        this.autoArrangeLayout();
                      }}
                    >
                      ${msg("Auto-arrange layout")}
                    </button>
                    <button
                      type="button"
                      @click=${(e: MouseEvent) => {
                        const d = (e.currentTarget as HTMLElement).closest("details");
                        if (d) d.open = false;
                        this.applyColumnPreset(2);
                      }}
                    >
                      ${msg("2-column grid")}
                    </button>
                    <button
                      type="button"
                      @click=${(e: MouseEvent) => {
                        const d = (e.currentTarget as HTMLElement).closest("details");
                        if (d) d.open = false;
                        this.applyColumnPreset(3);
                      }}
                    >
                      ${msg("3-column grid")}
                    </button>
                    <button
                      type="button"
                      @click=${(e: MouseEvent) => {
                        const d = (e.currentTarget as HTMLElement).closest("details");
                        if (d) d.open = false;
                        this.resetLayout();
                      }}
                    >
                      ${msg("Reset layout")}
                    </button>
                    <button
                      type="button"
                      @click=${(e: MouseEvent) => {
                        const d = (e.currentTarget as HTMLElement).closest("details");
                        if (d) d.open = false;
                        this.startSaveTemplate();
                      }}
                    >
                      ${msg("Save page as template")}
                    </button>
                    <button
                      type="button"
                      @click=${(e: MouseEvent) => {
                        const d = (e.currentTarget as HTMLElement).closest("details");
                        if (d) d.open = false;
                        this.startSaveSnapshot();
                      }}
                    >
                      ${msg("Save snapshot")}
                    </button>
                    <div class="menu-sep"></div>
                    <button
                      type="button"
                      @click=${(e: MouseEvent) => {
                        const d = (e.currentTarget as HTMLElement).closest("details");
                        if (d) d.open = false;
                        this.exportPageHtml();
                      }}
                    >
                      ${msg("Export page as HTML")}
                    </button>
                    <button
                      type="button"
                      @click=${(e: MouseEvent) => {
                        const d = (e.currentTarget as HTMLElement).closest("details");
                        if (d) d.open = false;
                        this.printDashboard();
                      }}
                    >
                      ${msg("Print / Save as PDF")}
                    </button>
                    <button
                      type="button"
                      @click=${(e: MouseEvent) => {
                        const d = (e.currentTarget as HTMLElement).closest("details");
                        if (d) d.open = false;
                        this.togglePresentationMode();
                      }}
                    >
                      ${msg("Presentation mode")}
                    </button>
                    <div class="menu-sep"></div>
                    <div class="menu-section-title">${msg("Auto-refresh API cards")}</div>
                    ${([0, 30, 60, 300] as const).map(
                      (sec) => html`
                        <button
                          type="button"
                          @click=${(e: MouseEvent) => {
                            const d = (e.currentTarget as HTMLElement).closest("details");
                            if (d) d.open = false;
                            this.setRefreshInterval(sec);
                          }}
                        >
                          ${this.refreshIntervalSec === sec ? "✓ " : ""}${
                            sec === 0
                              ? msg("Off")
                              : sec === 30
                                ? msg("Every 30s")
                                : sec === 60
                                  ? msg("Every 1m")
                                  : msg("Every 5m")
                          }
                        </button>
                      `,
                    )}
                    ${
                      this.lastAPICalls.size > 0
                        ? html`<button
                            type="button"
                            @click=${(e: MouseEvent) => {
                              const d = (e.currentTarget as HTMLElement).closest("details");
                              if (d) d.open = false;
                              void this.refreshAllAPICards();
                            }}
                          >
                            ${msg("Refresh API cards now")}
                          </button>`
                        : null
                    }
                  `
                : null
            }
            ${
              this.snapshots.length > 0
                ? html`
                    <div class="menu-sep"></div>
                    <div class="menu-section-title">${msg("Snapshots")}</div>
                    ${this.snapshots.map(
                      (snap) => html`
                        <div class="tpl-row">
                          <button
                            type="button"
                            class="tpl-apply"
                            @click=${(e: MouseEvent) => {
                              const d = (e.currentTarget as HTMLElement).closest("details");
                              if (d) d.open = false;
                              void this.applySnapshot(snap);
                            }}
                          >
                            ${snap.name} (${snap.surfaces.length})
                          </button>
                          <button
                            type="button"
                            class="tpl-del"
                            aria-label=${msg(str`Delete snapshot: ${snap.name}`)}
                            @click=${() => this.removeSnapshot(snap.id)}
                          >
                            ×
                          </button>
                        </div>
                      `,
                    )}
                  `
                : null
            }
            ${
              pageKeys.length >= 2
                ? html`
                    <div class="menu-sep"></div>
                    <button
                      type="button"
                      ?disabled=${activePageIdx <= 0}
                      @click=${() => this.moveActivePage(-1)}
                    >
                      ${msg("Move page left")}
                    </button>
                    <button
                      type="button"
                      ?disabled=${activePageIdx === -1 || activePageIdx >= pageKeys.length - 1}
                      @click=${() => this.moveActivePage(1)}
                    >
                      ${msg("Move page right")}
                    </button>
                  `
                : null
            }
            ${
              this.templates.length > 0
                ? html`
                    <div class="menu-sep"></div>
                    <div class="menu-section-title">${msg("Dashboard templates")}</div>
                    ${this.templates.map(
                      (tpl) => html`
                        <div class="tpl-row">
                          <button
                            type="button"
                            class="tpl-apply"
                            @click=${(e: MouseEvent) => {
                              const d = (e.currentTarget as HTMLElement).closest("details");
                              if (d) d.open = false;
                              this.applyTemplate(tpl);
                            }}
                          >
                            ${tpl.name}
                          </button>
                          <button
                            type="button"
                            class="tpl-del"
                            aria-label=${msg(str`Delete template: ${tpl.name}`)}
                            @click=${() => this.removeTemplate(tpl.id)}
                          >
                            ×
                          </button>
                        </div>
                      `,
                    )}
                  `
                : null
            }
            ${
              panels.length
                ? html`
                    <div class="menu-sep"></div>
                    <details class="panel-management">
                      <summary>${msg("Manage panels")}</summary>
                      ${panels.map(
                        (panel) =>
                          html`<button type="button" @click=${() => this.openPanel(panel.id)}>
                            ${panel.title || panel.id}
                          </button>`,
                      )}
                    </details>
                  `
                : null
            }
          </div>
        </details>
      </div>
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
              ${s.display !== "panel" && this.effectivePage(s) === this.activePage ? msg("Show form") : msg("Go to form")}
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

  private renderKindFilterBar() {
    const cards = this.pages.get(this.activePage) ?? [];
    const kinds = [...new Set(cards.map((c) => c.kind))];
    if (kinds.length < 2 && !this.kindFilter) return null;
    return html`<div class="kind-filter-bar" role="group" aria-label=${msg("Filter by card type")}>
      <button
        type="button"
        class="kind-chip ${this.kindFilter === "" ? "active" : ""}"
        aria-pressed=${this.kindFilter === "" ? "true" : "false"}
        @click=${() => {
          this.kindFilter = "";
        }}
      >
        ${msg("All")} (${cards.length})
      </button>
      ${kinds.map((kind) => {
        const count = cards.filter((c) => c.kind === kind).length;
        const active = this.kindFilter === kind;
        return html`<button
          type="button"
          class="kind-chip ${active ? "active" : ""}"
          aria-pressed=${active ? "true" : "false"}
          @click=${() => {
            this.kindFilter = active ? "" : kind;
          }}
        >
          ${kind} (${count})
        </button>`;
      })}
    </div>`;
  }

  private renderPage(page: string, cards: Surface[]) {
    const boxes = page === this.activePage ? this.boxes : (this.pageBoxes.get(page) ?? {});
    const query = page === this.activePage ? this.cardQuery.trim() : "";
    const kindFilter = page === this.activePage ? this.kindFilter : "";
    const visibleCards = cards.filter((c) => {
      if (kindFilter && c.kind !== kindFilter) return false;
      if (!query) return true;
      return (
        matchesSearch(this.displayCardTitle(c), query) ||
        matchesSearch(c.kind, query) ||
        matchesSearch(c.id, query)
      );
    });
    // In a narrow canvas cards stack in box order; the DOM order stays.
    const order = Object.keys(boxes).sort(
      (a, b) => boxes[a].y - boxes[b].y || boxes[a].x - boxes[b].x,
    );
    return html`
      <section
        role="tabpanel"
        aria-label=${this.displayPageLabel(page)}
        ?hidden=${page !== this.activePage}
      >
        <div class="grid">
          ${repeat(
            visibleCards,
            (s) => s.id,
            (s) => {
              const title = this.displayCardTitle(s);
              const collapsed = this.collapsedCards.includes(s.id);
              const isUpdated = this.recentlyUpdated.includes(s.id);
              const isHighlighted = this.highlightedCardId === s.id;
              return html`<metamong-surface-card
                class="${isUpdated ? "recently-updated" : ""} ${isHighlighted ? "jump-highlight" : ""}"
                style=${styleMap(this.placement(s.id, boxes, order, collapsed))}
                .sessionId=${this.sessionId}
                .sessionStatus=${this.sessionStatus}
                .surface=${s}
                .displayTitle=${title}
                .collapsed=${collapsed}
                .apiState=${this.apiStates.get(s.id)}
                .movable=${!this.narrow && !this.layoutLocked}
                .formSendState=${this.formStates.get(s.id)?.state}
                @card-grab=${(e: CustomEvent<CardGrab>) => this.onGrab(e, s.id)}
                @panel-open=${this.onPanelOpen}
                @canvas-api=${(e: CustomEvent<CardAPIAction>) => this.onCanvasAPI(e, s)}
                @agent-draft-copied=${() => this.recordAction(s, msg("Draft copied"))}
              >
                ${
                  isUpdated
                    ? html`<span class="updated-badge" slot="header-actions"
                        >${msg("Updated")}</span
                      >`
                    : null
                }
                <button
                  type="button"
                  class="card-hdr-btn"
                  slot="header-actions"
                  aria-label=${msg(str`Ask about card: ${title}`)}
                  title=${msg("Ask in chat")}
                  @pointerdown=${(event: PointerEvent) => event.stopPropagation()}
                  @click=${() => this.askAboutCard(s)}
                >
                  💬
                </button>
                <button
                  type="button"
                  class="card-hdr-btn"
                  slot="header-actions"
                  aria-label=${collapsed ? msg(str`Expand card: ${title}`) : msg(str`Collapse card: ${title}`)}
                  title=${collapsed ? msg("Expand card") : msg("Collapse card")}
                  @pointerdown=${(event: PointerEvent) => event.stopPropagation()}
                  @click=${() => this.toggleCardCollapse(s.id)}
                >
                  ${collapsed ? "+" : "−"}
                </button>
                <button
                  type="button"
                  class="card-hdr-btn"
                  slot="header-actions"
                  aria-label=${msg(str`Focus view: ${title}`)}
                  title=${msg("Focus view")}
                  @pointerdown=${(event: PointerEvent) => event.stopPropagation()}
                  @click=${() => {
                    this.focusedCardId = s.id;
                  }}
                >
                  ⤢
                </button>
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
                  <summary aria-label=${msg(str`Card menu: ${title}`)}>⋯</summary>
                  <div class="card-menu-list">
                    <button
                      type="button"
                      @click=${(event: MouseEvent) => {
                        const actions = (event.currentTarget as HTMLButtonElement).closest(
                          "details",
                        );
                        if (actions) this.closeCardActions(actions);
                        this.startRenameCard(s);
                      }}
                    >
                      ${msg("Rename card")}
                    </button>
                    <button
                      type="button"
                      @click=${(event: MouseEvent) => {
                        const actions = (event.currentTarget as HTMLButtonElement).closest(
                          "details",
                        );
                        if (actions) this.closeCardActions(actions);
                        void this.copyCardContent(s);
                      }}
                    >
                      ${msg("Copy content")}
                    </button>
                    <button
                      type="button"
                      @click=${(event: MouseEvent) => {
                        const actions = (event.currentTarget as HTMLButtonElement).closest(
                          "details",
                        );
                        if (actions) this.closeCardActions(actions);
                        this.exportCardFile(s);
                      }}
                    >
                      ${msg("Export file")}
                    </button>
                    <button
                      type="button"
                      @click=${(event: MouseEvent) => {
                        const actions = (event.currentTarget as HTMLButtonElement).closest(
                          "details",
                        );
                        if (actions) this.closeCardActions(actions);
                        this.startMoveCard(s);
                      }}
                    >
                      ${msg("Move to page")}
                    </button>
                    ${
                      s.kind !== "custom-mod" && s.input !== "waiting"
                        ? html`<button
                            type="button"
                            @click=${(event: MouseEvent) => {
                              const actions = (event.currentTarget as HTMLButtonElement).closest(
                                "details",
                              );
                              if (actions) this.closeCardActions(actions);
                              void this.duplicateCard(s);
                            }}
                          >
                            ${msg("Duplicate card")}
                          </button>`
                        : null
                    }
                    <div class="menu-sep"></div>
                    <button
                      type="button"
                      @click=${(event: MouseEvent) => {
                        const actions = (event.currentTarget as HTMLButtonElement).closest(
                          "details",
                        );
                        if (actions) this.closeCardActions(actions);
                        this.dispatchEvent(
                          new CustomEvent("promote-mod", {
                            detail: {
                              sessionId: this.sessionId,
                              surfaceId: s.id,
                              title,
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
                      class="danger"
                      aria-label=${msg(str`Delete card: ${title}`)}
                      ?disabled=${this.deleting || s.input === "waiting"}
                      @click=${(event: MouseEvent) => {
                        const actions = (event.currentTarget as HTMLButtonElement).closest(
                          "details",
                        );
                        if (actions) this.closeCardActions(actions);
                        void this.deleteCard(s);
                      }}
                    >
                      ${msg("Delete card")}
                    </button>
                  </div>
                </details>
              </metamong-surface-card>`;
            },
          )}
        </div>
      </section>
    `;
  }

  private renderPresentationOverlay() {
    if (!this.presentationMode) return null;
    const keys = [...this.pages.keys()];
    const idx = Math.max(0, keys.indexOf(this.activePage));
    const cards = this.pages.get(this.activePage) ?? [];
    const boxes = this.pageBoxes.get(this.activePage) ?? this.boxes;
    const order = Object.keys(boxes).sort(
      (a, b) => boxes[a].y - boxes[b].y || boxes[a].x - boxes[b].x,
    );
    return html`<div
      class="presentation-overlay"
      role="dialog"
      aria-modal="true"
      aria-label=${msg("Presentation mode")}
    >
      <div class="presentation-head">
        <span class="presentation-title">${this.displayPageLabel(this.activePage)}</span>
        <button
          type="button"
          class="lock-btn"
          @click=${() => {
            this.presentationMode = false;
          }}
        >
          ${msg("Exit presentation")} (Esc)
        </button>
      </div>
      <div class="presentation-body">
        <div class="grid">
          ${repeat(
            cards,
            (s) => s.id,
            (s) =>
              html`<metamong-surface-card
                style=${styleMap(this.placement(s.id, boxes, order, false))}
                .sessionId=${this.sessionId}
                .sessionStatus=${this.sessionStatus}
                .surface=${s}
                .displayTitle=${this.displayCardTitle(s)}
                .apiState=${this.apiStates.get(s.id)}
                .movable=${false}
                .formSendState=${this.formStates.get(s.id)?.state}
                @panel-open=${this.onPanelOpen}
                @canvas-api=${(e: CustomEvent<CardAPIAction>) => this.onCanvasAPI(e, s)}
              ></metamong-surface-card>`,
          )}
        </div>
      </div>
      <div class="presentation-footer">
        <button
          type="button"
          class="lock-btn"
          ?disabled=${keys.length < 2}
          @click=${() => this.stepPresentationPage(-1)}
        >
          ← ${msg("Previous")}
        </button>
        <span>${idx + 1} / ${Math.max(1, keys.length)}</span>
        <button
          type="button"
          class="lock-btn"
          ?disabled=${keys.length < 2}
          @click=${() => this.stepPresentationPage(1)}
        >
          ${msg("Next")} →
        </button>
      </div>
    </div>`;
  }

  private renderFocusModal() {
    if (this.focusedCardId === undefined) return null;
    const target = this.surfaces.find((s) => s.id === this.focusedCardId);
    if (!target) return null;
    const title = this.displayCardTitle(target);
    return html`<div class="focus-overlay">
      <button
        type="button"
        class="shade"
        tabindex="-1"
        aria-label=${msg("Close focus view")}
        @click=${() => {
          this.focusedCardId = undefined;
        }}
      ></button>
      <div class="focus-dialog" role="dialog" aria-label=${title}>
        <metamong-surface-card
          .sessionId=${this.sessionId}
          .sessionStatus=${this.sessionStatus}
          .surface=${target}
          .displayTitle=${title}
          .apiState=${this.apiStates.get(target.id)}
          .movable=${false}
          .formSendState=${this.formStates.get(target.id)?.state}
          @panel-open=${this.onPanelOpen}
          @canvas-api=${(e: CustomEvent<CardAPIAction>) => this.onCanvasAPI(e, target)}
          @agent-draft-copied=${() => this.recordAction(target, msg("Draft copied"))}
        >
          <button
            type="button"
            class="card-hdr-btn"
            slot="header-actions"
            aria-label=${msg("Close focus view")}
            @click=${() => {
              this.focusedCardId = undefined;
            }}
          >
            ×
          </button>
        </metamong-surface-card>
      </div>
    </div>`;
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

  private placement(
    id: string,
    boxes: Boxes,
    order: string[],
    collapsed = false,
  ): Record<string, string> {
    const b = boxes[id];
    if (b === undefined) return {};
    const h = collapsed ? 2 : b.h;
    if (this.narrow) {
      return {
        "grid-column": "1 / -1",
        "grid-row": `span ${h}`,
        order: String(order.indexOf(id)),
      };
    }
    return { "grid-column": `${b.x + 1} / span ${b.w}`, "grid-row": `${b.y + 1} / span ${h}` };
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
