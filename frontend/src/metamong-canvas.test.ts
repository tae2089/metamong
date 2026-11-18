import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Surface } from "./wails";

type Listener = (sessionId: string, s: Surface) => void;
const fake = vi.hoisted(() => ({
  load: (() => Promise.resolve([])) as (sessionId: string) => Promise<Surface[]>,
  listeners: new Set<(sessionId: string, s: Surface) => void>(),
}));

vi.mock("./wails", () => ({
  listSurfaces: (sessionId: string) => fake.load(sessionId),
  onSurfaceChanged: (cb: Listener) => {
    fake.listeners.add(cb);
    return () => fake.listeners.delete(cb);
  },
}));

import "./metamong-canvas";
import type { MetamongCanvas } from "./metamong-canvas";

function surface(id: string, title: string, revision: number): Surface {
  return { id, kind: "vega-lite", title, payload: {}, revision };
}

const session = "s1";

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
  });
});
