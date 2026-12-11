import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InputClose, InputEnd, InputState, Surface } from "../lib/wails";

type Listener = (sessionId: string, s: Surface) => void;
type CloseListener = (sessionId: string, c: InputClose) => void;
const fake = vi.hoisted(() => ({
  load: (() => Promise.resolve([])) as (sessionId: string) => Promise<Surface[]>,
  listeners: new Set<(sessionId: string, s: Surface) => void>(),
  closeListeners: new Set<(sessionId: string, c: InputClose) => void>(),
  cancels: [] as unknown[][],
  upserts: [] as unknown[][],
  restores: [] as unknown[][],
}));

vi.mock("../lib/wails", () => ({
  listSurfaces: (sessionId: string) => fake.load(sessionId),
  onSurfaceChanged: (cb: Listener) => {
    fake.listeners.add(cb);
    return () => fake.listeners.delete(cb);
  },
  onInputClosed: (cb: CloseListener) => {
    fake.closeListeners.add(cb);
    return () => fake.closeListeners.delete(cb);
  },
  submitForm: () => Promise.resolve(),
  cancelForm: (...args: unknown[]) => {
    fake.cancels.push(args);
    return Promise.resolve();
  },
  onFormRejected: () => () => {},
  runCanvasAPI: vi.fn(async () => ({ ok: true })),
  upsertCanvasSurface: (sessionId: string, item: Surface) => {
    fake.upserts.push([sessionId, item]);
    return Promise.resolve({ ...item, revision: 1 });
  },
  restoreCanvasSnapshot: (sessionId: string, items: Surface[]) => {
    fake.restores.push([sessionId, items]);
    return Promise.resolve(items);
  },
}));

import "./metamong-canvas";
import type { MetamongCanvas } from "./metamong-canvas";

function surface(id: string, title: string, revision: number): Surface {
  return { id, kind: "vega-lite", title, payload: {}, revision };
}

function formSurface(id: string, revision: number, input: InputState): Surface {
  return { ...surface(id, id, revision), input };
}

const session = "s1";

function close(surfaceId: string, revision: number, status: InputEnd, sessionId = session) {
  fake.closeListeners.forEach((cb) => cb(sessionId, { surface_id: surfaceId, revision, status }));
}

/** The input result each card shows, in card order ("" while waiting or not a form). */
async function cardStatuses(el: MetamongCanvas): Promise<string[]> {
  await el.updateComplete;
  const cards = [...(el.shadowRoot?.querySelectorAll("metamong-surface-card") ?? [])];
  await Promise.all(cards.map((c) => c.updateComplete));
  return cards.map((c) => c.shadowRoot?.querySelector(".input-status")?.textContent?.trim() ?? "");
}

function seed(list: Surface[]) {
  fake.load = (id) => Promise.resolve(id === session ? list : []);
}

function emit(s: Surface, sessionId = session) {
  fake.listeners.forEach((cb) => cb(sessionId, s));
}

function attach(sessionId = session): MetamongCanvas {
  const el = document.createElement("metamong-canvas");
  el.sessionId = sessionId;
  document.body.append(el);
  return el;
}

/** Mounts the canvas and waits until the loading message is gone. */
async function mount(sessionId = session): Promise<MetamongCanvas> {
  const el = attach(sessionId);
  await vi.waitFor(() => expect(text(el)).not.toContain("Loading"));
  return el;
}

function text(el: MetamongCanvas): string {
  return el.shadowRoot?.textContent ?? "";
}

/** Titles as the user sees them, in card order. */
async function cardTitles(el: MetamongCanvas): Promise<string[]> {
  await el.updateComplete;
  const cards = [...(el.shadowRoot?.querySelectorAll("metamong-surface-card") ?? [])];
  await Promise.all(cards.map((c) => c.updateComplete));
  return cards.map((c) => c.shadowRoot?.querySelector("h2")?.textContent ?? "");
}

describe("metamong-canvas", () => {
  beforeEach(() => {
    seed([]);
    fake.listeners.clear();
    fake.closeListeners.clear();
    fake.cancels = [];
  });
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("shows a separate shortcut for a waiting form on another page", async () => {
    seed([surface("main", "Main", 1), { ...formSurface("form", 2, "waiting"), page: "Orders" }]);
    const el = await mount();
    const root = el.shadowRoot;
    if (root === null) throw new Error("Missing canvas shadow root");
    expect(root.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("기본");
    const jump = [...root.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("폼으로 이동"),
    );
    if (jump === undefined) throw new Error("Missing form shortcut");
    jump.click();
    await el.updateComplete;
    expect(root.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain(
      "Orders",
    );
    expect(root.textContent).not.toContain("폼으로 이동");
  });

  it("shows surfaces that existed before load", async () => {
    seed([surface("a", "first", 1), surface("b", "second", 2)]);

    const el = await mount();

    expect(await cardTitles(el)).toEqual(["first", "second"]);
  });

  it("selects the first tab after merging the initial list with earlier events", async () => {
    let resolve: (list: Surface[]) => void = () => undefined;
    fake.load = () => new Promise((r) => (resolve = r));
    const el = attach();
    emit({ ...surface("orders", "Orders", 2), page: "Orders" });
    await el.updateComplete;
    resolve([surface("overview", "Overview", 1)]);
    await vi.waitFor(() =>
      expect(
        el.shadowRoot?.querySelector('[role="tab"][aria-selected="true"]')?.textContent,
      ).toContain("기본"),
    );
  });

  it("marks a background tab until the user opens it", async () => {
    seed([surface("main", "Main", 1), { ...surface("orders", "Orders", 2), page: "Orders" }]);
    const el = await mount();
    emit({ ...surface("orders", "Updated Orders", 3), page: "Orders" });
    await el.updateComplete;
    const root = el.shadowRoot;
    expect(root?.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain(
      "기본",
    );
    const tabs = root?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    const orders = tabs?.[1];
    expect(orders?.querySelector('[aria-label="새 변경"]')).toBeTruthy();
    orders?.click();
    await el.updateComplete;
    expect(orders?.getAttribute("aria-selected")).toBe("true");
    expect(orders?.querySelector('[aria-label="새 변경"]')).toBeNull();
  });

  it("keeps the grid form locked after sending from the detail panel", async () => {
    seed([formSurface("form", 1, "waiting")]);
    const el = await mount();
    const root = el.shadowRoot;
    const grid = root?.querySelector("metamong-surface-card");
    grid?.dispatchEvent(new CustomEvent("panel-open", { detail: "form" }));
    await el.updateComplete;
    const panel = root?.querySelector<HTMLElementTagNameMap["metamong-surface-card"]>(
      '[role="dialog"] metamong-surface-card',
    );
    await panel?.updateComplete;
    expect(panel?.shadowRoot?.querySelector('[aria-label="카드 크기"]')).toBeNull();
    panel?.shadowRoot?.querySelector<HTMLButtonElement>(".cancel")?.click();
    root?.querySelector<HTMLButtonElement>(".panel-close")?.click();
    await el.updateComplete;
    await grid?.updateComplete;
    const cancel = grid?.shadowRoot?.querySelector<HTMLButtonElement>(".cancel");
    expect(cancel?.disabled).toBe(true);
    cancel?.click();
    expect(fake.cancels).toEqual([[session, "form", 1]]);
  });

  it("appends a new surface and updates a known one in place", async () => {
    seed([surface("a", "first", 1), surface("b", "second", 2)]);
    const el = await mount();

    emit(surface("c", "third", 3));
    emit(surface("a", "first v2", 4));

    expect(await cardTitles(el)).toEqual(["first v2", "second", "third"]);
  });

  it("ignores an event older than the surface it already shows", async () => {
    const el = await mount();

    emit(surface("a", "new", 5));
    emit(surface("a", "old", 4));

    expect(await cardTitles(el)).toEqual(["new"]);
  });

  it("keeps a newer event that arrived while the initial list was loading", async () => {
    let resolve: (list: Surface[]) => void = () => undefined;
    fake.load = () => new Promise((r) => (resolve = r));
    const el = attach();

    emit(surface("c", "third", 3));
    emit(surface("a", "first v2", 4));
    resolve([surface("a", "first", 1), surface("b", "second", 2)]);
    await vi.waitFor(() => expect(text(el)).not.toContain("Loading"));

    expect(await cardTitles(el)).toEqual(["first v2", "second", "third"]);
  });

  it("shows an error when the initial list fails to load", async () => {
    fake.load = () => Promise.reject(new Error("backend down"));

    const el = attach();

    await vi.waitFor(() => expect(text(el)).toContain("Could not load surfaces"));
    expect(text(el)).not.toContain("No surfaces yet");
  });

  it("shows only the surfaces of its own session", async () => {
    fake.load = (id) =>
      Promise.resolve(id === "s1" ? [surface("a", "mine", 1)] : [surface("a", "other", 1)]);
    const el = await mount("s1");

    emit(surface("b", "other event", 2), "s2");
    emit(surface("a", "other update", 3), "s2");

    expect(await cardTitles(el)).toEqual(["mine"]);
  });

  it("shows an empty state when there are no surfaces", async () => {
    const el = await mount();

    expect(el.shadowRoot?.textContent).toContain("No surfaces yet");
  });

  it("stops listening after it is removed", async () => {
    const el = await mount();

    el.remove();

    expect(fake.listeners.size).toBe(0);
    expect(fake.closeListeners.size).toBe(0);
  });

  it("ends a shown form when its request closes", async () => {
    seed([formSurface("a", 3, "waiting")]);
    const el = await mount();

    close("a", 3, "submitted");

    expect(await cardStatuses(el)).toEqual(["제출됨"]);
  });

  it("ignores a close for another revision of the form", async () => {
    seed([formSurface("a", 4, "waiting")]);
    const el = await mount();

    close("a", 3, "cancelled");

    expect(await cardStatuses(el)).toEqual([""]);
  });

  it("keeps a newer form waiting after a close of an older revision", async () => {
    const el = await mount();

    close("a", 3, "cancelled");
    emit(formSurface("a", 4, "waiting"));

    expect(await cardStatuses(el)).toEqual([""]);
  });

  it("ignores a close from another session", async () => {
    seed([formSurface("a", 3, "waiting")]);
    const el = await mount();

    close("a", 3, "cancelled", "s2");

    expect(await cardStatuses(el)).toEqual([""]);
  });

  it("applies a close that arrived before the form", async () => {
    const el = await mount();

    close("a", 3, "timeout");
    emit(formSurface("a", 3, "waiting"));

    expect(await cardStatuses(el)).toEqual(["시간 초과"]);
  });

  it("applies a close that arrived while the list was loading", async () => {
    let resolve: (list: Surface[]) => void = () => undefined;
    fake.load = () => new Promise((r) => (resolve = r));
    const el = attach();

    close("a", 3, "cancelled");
    resolve([formSurface("a", 3, "waiting")]);
    await vi.waitFor(() => expect(text(el)).not.toContain("Loading"));

    expect(await cardStatuses(el)).toEqual(["취소됨"]);
  });

  it("keeps the ended state over a waiting copy of the same revision", async () => {
    let resolve: (list: Surface[]) => void = () => undefined;
    fake.load = () => new Promise((r) => (resolve = r));
    const el = attach();

    emit(formSurface("a", 3, "waiting"));
    resolve([formSurface("a", 3, "submitted")]);
    await vi.waitFor(() => expect(text(el)).not.toContain("Loading"));

    expect(await cardStatuses(el)).toEqual(["제출됨"]);
  });

  it("cancels a form in its own session", async () => {
    seed([formSurface("a", 3, "waiting")]);
    const el = await mount();
    await cardStatuses(el);

    const card = el.shadowRoot?.querySelector("metamong-surface-card");
    card?.shadowRoot?.querySelector<HTMLButtonElement>("button.cancel")?.click();

    expect(fake.cancels).toEqual([[session, "a", 3]]);
  });
});

function withLayout(s: Surface, x: number, y: number, w: number, h: number): Surface {
  return { ...s, layout: { x, y, w, h } };
}

/** Grid placement of each card as "column / row", in card order. */
async function placements(el: MetamongCanvas): Promise<string[]> {
  await el.updateComplete;
  const cards = [...(el.shadowRoot?.querySelectorAll("metamong-surface-card") ?? [])];
  return cards.map(
    (c) => `${c.style.getPropertyValue("grid-column")} ; ${c.style.getPropertyValue("grid-row")}`,
  );
}

async function cardPart(el: MetamongCanvas, i: number, selector: string): Promise<Element> {
  await el.updateComplete;
  const card = el.shadowRoot?.querySelectorAll("metamong-surface-card")[i];
  await card?.updateComplete;
  const part = card?.shadowRoot?.querySelector(selector);
  if (part === null || part === undefined) throw new Error(`no ${selector} in card ${i}`);
  return part;
}

/** Presses at (0,0) on part, moves by (dx,dy) px, and releases. */
function drag(part: Element, dx: number, dy: number) {
  const opts = { bubbles: true, composed: true, button: 0, clientX: 0, clientY: 0 };
  part.dispatchEvent(new PointerEvent("pointerdown", opts));
  window.dispatchEvent(new PointerEvent("pointermove", { ...opts, clientX: dx, clientY: dy }));
  window.dispatchEvent(new PointerEvent("pointerup", { ...opts, clientX: dx, clientY: dy }));
}

describe("metamong-canvas layout", () => {
  const key = `metamong.canvasLayout.${session}`;

  beforeEach(() => {
    seed([]);
    fake.listeners.clear();
    fake.closeListeners.clear();
    // 12 columns of 100px pitch: 12*100 - 12 gap + 32 padding.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ width: 1220, height: 800 }),
    );
  });
  afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("places cards on the grid by their layout", async () => {
    seed([
      withLayout(surface("a", "a", 1), 0, 0, 6, 8),
      withLayout(surface("b", "b", 2), 6, 0, 6, 8),
    ]);

    const el = await mount();

    expect(await placements(el)).toEqual(["1 / span 6 ; 1 / span 8", "7 / span 6 ; 1 / span 8"]);
  });

  it("stacks cards without layout full width", async () => {
    seed([surface("a", "a", 1), surface("b", "b", 2)]);

    const el = await mount();

    expect(await placements(el)).toEqual(["1 / span 12 ; 1 / span 8", "1 / span 12 ; 9 / span 8"]);
  });

  it("moves a card dragged by its title and saves the layout", async () => {
    seed([
      withLayout(surface("a", "a", 1), 0, 0, 6, 4),
      withLayout(surface("b", "b", 2), 6, 0, 6, 4),
    ]);
    const el = await mount();

    drag(await cardPart(el, 0, "header"), 600, 0);

    expect(await placements(el)).toEqual(["7 / span 6 ; 1 / span 4", "7 / span 6 ; 5 / span 4"]);
    expect(JSON.parse(localStorage.getItem(key) ?? "{}")).toEqual({
      a: { x: 6, y: 0, w: 6, h: 4 },
      b: { x: 6, y: 4, w: 6, h: 4 },
    });
  });

  it("resizes a card by its corner handle", async () => {
    seed([
      withLayout(surface("a", "a", 1), 0, 0, 6, 4),
      withLayout(surface("b", "b", 2), 6, 0, 6, 4),
    ]);
    const el = await mount();

    drag(await cardPart(el, 0, '[aria-label="카드 크기"]'), 200, 52);

    expect(await placements(el)).toEqual(["1 / span 8 ; 1 / span 5", "7 / span 6 ; 6 / span 4"]);
  });

  it("does not drag from a button in the title", async () => {
    seed([withLayout(formSurface("a", 1, "waiting"), 0, 0, 6, 4)]);
    const el = await mount();

    drag(await cardPart(el, 0, "button.cancel"), 600, 0);

    expect(await placements(el)).toEqual(["1 / span 6 ; 1 / span 4"]);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("uses the saved layout over the agent's", async () => {
    localStorage.setItem(key, JSON.stringify({ a: { x: 3, y: 0, w: 4, h: 5 } }));
    seed([withLayout(surface("a", "a", 1), 0, 0, 6, 8)]);

    const el = await mount();

    expect(await placements(el)).toEqual(["4 / span 4 ; 1 / span 5"]);
  });

  it("discards the previous page's saved box when a card moves", async () => {
    localStorage.setItem(key, JSON.stringify({ a: { x: 3, y: 0, w: 4, h: 5, page: "Orders" } }));
    seed([{ ...surface("a", "Orders", 1), page: "Orders" }]);
    const el = await mount();
    expect(await placements(el)).toEqual(["4 / span 4 ; 1 / span 5"]);
    emit({ ...surface("a", "Reports", 2), page: "Reports" });
    expect(await placements(el)).toEqual(["1 / span 12 ; 1 / span 8"]);
    expect(JSON.parse(localStorage.getItem(key) ?? "{}")).toEqual({});
    expect(el.shadowRoot?.querySelector('[role="tabpanel"]')?.getAttribute("aria-label")).toBe(
      "Reports",
    );
  });

  it("keeps a redrawn card without layout where the user put it", async () => {
    seed([withLayout(surface("a", "a", 1), 0, 0, 6, 4)]);
    const el = await mount();
    drag(await cardPart(el, 0, "header"), 300, 0);

    emit(surface("a", "a v2", 2));

    expect(await placements(el)).toEqual(["4 / span 6 ; 1 / span 4"]);
  });

  it("places a card that arrives during a drag", async () => {
    seed([withLayout(surface("a", "a", 1), 0, 0, 6, 4)]);
    const el = await mount();
    const header = await cardPart(el, 0, "header");

    press(header);
    move(300, 0);
    emit(surface("c", "c", 2));
    await el.updateComplete;
    move(600, 0);
    release(600, 0);

    expect(await placements(el)).toEqual(["7 / span 6 ; 1 / span 4", "1 / span 12 ; 5 / span 8"]);
    expect(Object.keys(JSON.parse(localStorage.getItem(key) ?? "{}"))).toEqual(["a", "c"]);
  });

  it("puts every card back when the drag is cancelled", async () => {
    seed([
      withLayout(surface("a", "a", 1), 0, 0, 6, 4),
      withLayout(surface("b", "b", 2), 6, 0, 6, 4),
    ]);
    const el = await mount();

    press(await cardPart(el, 0, "header"));
    move(600, 0);
    window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1 }));

    expect(await placements(el)).toEqual(["1 / span 6 ; 1 / span 4", "7 / span 6 ; 1 / span 4"]);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("saves nothing when a card is pressed and released in place", async () => {
    seed([withLayout(surface("a", "a", 1), 0, 0, 6, 4)]);
    const el = await mount();

    drag(await cardPart(el, 0, "header"), 20, 10);

    expect(await placements(el)).toEqual(["1 / span 6 ; 1 / span 4"]);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("ignores another pointer during a drag", async () => {
    seed([withLayout(surface("a", "a", 1), 0, 0, 6, 4)]);
    const el = await mount();

    press(await cardPart(el, 0, "header"));
    move(600, 0, 2);
    release(600, 0, 2);
    release(300, 0);

    expect(await placements(el)).toEqual(["4 / span 6 ; 1 / span 4"]);
  });

  it("stops a drag when the canvas is removed", async () => {
    seed([withLayout(surface("a", "a", 1), 0, 0, 6, 4)]);
    const el = await mount();

    press(await cardPart(el, 0, "header"));
    el.remove();
    move(600, 0);
    release(600, 0);

    expect(localStorage.getItem(key)).toBeNull();
  });

  it("locks layout so dragging is disabled, collapses cards, opens focus view, filters cards, and emits ask-about-card", async () => {
    seed([
      withLayout(surface("rev", "Revenue Chart", 1), 0, 0, 6, 6),
      withLayout(surface("usr", "Active Users", 1), 6, 0, 6, 6),
    ]);
    const el = await mount();
    const root = el.shadowRoot;
    expect(root).not.toBeNull();
    if (!root) return;

    // Filter cards
    const search = root.querySelector<HTMLInputElement>(".canvas-search");
    expect(search).not.toBeNull();
    if (!search) return;
    search.value = "Active";
    search.dispatchEvent(new Event("input"));
    await el.updateComplete;
    expect(root.querySelectorAll(".grid metamong-surface-card")).toHaveLength(1);
    search.value = "";
    search.dispatchEvent(new Event("input"));
    await el.updateComplete;
    expect(root.querySelectorAll(".grid metamong-surface-card")).toHaveLength(2);

    // Lock layout prevents drag
    const lockBtn = root.querySelector<HTMLButtonElement>(".lock-btn");
    expect(lockBtn).not.toBeNull();
    if (!lockBtn) return;
    lockBtn.click();
    await el.updateComplete;
    expect(lockBtn.getAttribute("aria-pressed")).toBe("true");
    drag(await cardPart(el, 0, "header"), 400, 0);
    expect(await placements(el)).toEqual(["1 / span 6 ; 1 / span 6", "7 / span 6 ; 1 / span 6"]);

    // Collapse card
    const firstCard = root.querySelectorAll("metamong-surface-card")[0];
    const hdrButtons = firstCard.querySelectorAll<HTMLButtonElement>(".card-hdr-btn");
    // [0]=Ask, [1]=Collapse, [2]=Focus
    const asked: unknown[] = [];
    el.addEventListener("ask-about-card", (e) => asked.push((e as CustomEvent).detail));
    hdrButtons[0].click();
    expect(asked).toHaveLength(1);

    hdrButtons[1].click();
    await el.updateComplete;
    expect(firstCard.collapsed).toBe(true);

    // Focus view opens modal
    hdrButtons[2].click();
    await el.updateComplete;
    expect(root.querySelector(".focus-dialog")).not.toBeNull();
  });

  it("filters cards by kind, highlights live updates, jumps to card, and applies column presets", async () => {
    const a: Surface = {
      id: "c1",
      kind: "kpi",
      title: "매출 요약",
      payload: { value: "100" },
      revision: 1,
      layout: { x: 0, y: 0, w: 12, h: 4 },
    };
    const b: Surface = {
      id: "c2",
      kind: "markdown",
      title: "주간 메모",
      payload: { content: "hi" },
      revision: 1,
      layout: { x: 0, y: 4, w: 12, h: 4 },
    };
    fake.load = () => Promise.resolve([a, b]);
    const el = await mount("s1");
    const root = el.shadowRoot;
    expect(root).not.toBeNull();
    if (!root) return;

    // Kind filter chips render when >= 2 kinds exist
    const chips = root.querySelectorAll<HTMLButtonElement>(".kind-chip");
    expect(chips.length).toBe(3); // All, kpi, markdown
    chips[1].click();
    await el.updateComplete;
    expect(root.querySelectorAll(".grid metamong-surface-card")).toHaveLength(1);
    chips[0].click();
    await el.updateComplete;
    expect(root.querySelectorAll(".grid metamong-surface-card")).toHaveLength(2);

    // Hangul choseong search works
    const search = root.querySelector<HTMLInputElement>(".canvas-search");
    expect(search).not.toBeNull();
    if (!search) return;
    search.value = "ㅁㅊ";
    search.dispatchEvent(new Event("input"));
    await el.updateComplete;
    expect(root.querySelectorAll(".grid metamong-surface-card")).toHaveLength(1);
    search.value = "";
    search.dispatchEvent(new Event("input"));
    await el.updateComplete;

    // Live surface update shows Updated badge & pulse class
    fake.listeners.forEach((cb) => cb("s1", { ...a, revision: 2 }));
    await el.updateComplete;
    const updatedCard = root.querySelector("metamong-surface-card.recently-updated");
    expect(updatedCard).not.toBeNull();
    expect(updatedCard?.querySelector(".updated-badge")).not.toBeNull();

    // Palette list & jumpToCard
    expect(el.listCardsForPalette().map((c) => c.id)).toEqual(["c1", "c2"]);
    await el.jumpToCard("c2");
    await el.updateComplete;
    expect(root.querySelector("metamong-surface-card.jump-highlight")).not.toBeNull();

    // 2-column preset
    el.applyColumnPreset(2);
    await el.updateComplete;
    expect(await placements(el)).toEqual(["1 / span 6 ; 1 / span 4", "7 / span 6 ; 1 / span 4"]);

    // Add user card via inline form
    fake.upserts = [];
    const addBtn = root.querySelector<HTMLButtonElement>(".add-card-btn");
    expect(addBtn).not.toBeNull();
    addBtn?.click();
    await el.updateComplete;
    const form = root.querySelector<HTMLFormElement>(".inline-bar");
    expect(form).not.toBeNull();
    form?.dispatchEvent(new Event("submit", { cancelable: true }));
    await el.updateComplete;
    expect(fake.upserts).toHaveLength(1);

    // Presentation mode toggles overlay, marks viewport inert, and responds to Escape
    el.togglePresentationMode();
    await el.updateComplete;
    expect(root.querySelector(".presentation-overlay")).not.toBeNull();
    expect(root.querySelector(".viewport")?.hasAttribute("inert")).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await el.updateComplete;
    expect(root.querySelector(".presentation-overlay")).toBeNull();

    // Duplicate card calls upsertCanvasSurface with copy ID
    fake.upserts = [];
    const dupBtn = Array.from(
      root.querySelectorAll<HTMLButtonElement>(".card-menu-list button"),
    ).find((btn) => btn.textContent?.includes("복제") || btn.textContent?.includes("Duplicate"));
    expect(dupBtn).not.toBeNull();
    dupBtn?.click();
    await el.updateComplete;
    expect(fake.upserts).toHaveLength(1);

    // Save snapshot & restore snapshot applies saved layout immediately
    fake.restores = [];
    const saveSnapBtn = Array.from(
      root.querySelectorAll<HTMLButtonElement>(".canvas-menu-list button"),
    ).find(
      (btn) =>
        btn.textContent?.includes("스냅샷 저장") || btn.textContent?.includes("Save snapshot"),
    );
    expect(saveSnapBtn).not.toBeNull();
    saveSnapBtn?.click();
    await el.updateComplete;
    root
      .querySelector<HTMLFormElement>(".inline-bar")
      ?.dispatchEvent(new Event("submit", { cancelable: true }));
    await el.updateComplete;
    expect(root.querySelector(".canvas-toast")?.textContent).toBeTruthy();

    const restoreBtn = root.querySelector<HTMLButtonElement>(".canvas-menu-list .tpl-apply");
    expect(restoreBtn).not.toBeNull();
    restoreBtn?.click();
    await el.updateComplete;
    expect(fake.restores).toHaveLength(1);

    // Auto-refresh interval setter updates toast and cleans up cleanly
    el.setRefreshInterval(30);
    await el.updateComplete;
    expect(root.querySelector(".canvas-toast")?.textContent).toContain("30");
    el.setRefreshInterval(0);
  });
});

function press(part: Element) {
  part.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      composed: true,
      button: 0,
      pointerId: 1,
      clientX: 0,
      clientY: 0,
    }),
  );
}

function move(x: number, y: number, pointerId = 1) {
  window.dispatchEvent(new PointerEvent("pointermove", { pointerId, clientX: x, clientY: y }));
}

function release(x: number, y: number, pointerId = 1) {
  window.dispatchEvent(new PointerEvent("pointerup", { pointerId, clientX: x, clientY: y }));
}
