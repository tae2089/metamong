import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InputClose, InputEnd, InputState, Surface } from "./wails";

type Listener = (sessionId: string, s: Surface) => void;
type CloseListener = (sessionId: string, c: InputClose) => void;
const fake = vi.hoisted(() => ({
  load: (() => Promise.resolve([])) as (sessionId: string) => Promise<Surface[]>,
  listeners: new Set<(sessionId: string, s: Surface) => void>(),
  closeListeners: new Set<(sessionId: string, c: InputClose) => void>(),
  cancels: [] as unknown[][],
}));

vi.mock("./wails", () => ({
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

  it("shows surfaces that existed before load", async () => {
    seed([surface("a", "first", 1), surface("b", "second", 2)]);

    const el = await mount();

    expect(await cardTitles(el)).toEqual(["first", "second"]);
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
