import { afterEach, describe, expect, it, vi } from "vitest";
import {
  arrange,
  arrangeColumns,
  clearLayouts,
  compact,
  moveBox,
  parseLayouts,
  readLayouts,
  resizeBox,
  writeLayouts,
  type Boxes,
} from "./canvas-layout";
import type { Layout } from "./wails";

function box(x: number, y: number, w: number, h: number): Layout {
  return { x, y, w, h };
}

describe("arrange", () => {
  it("stacks new cards full width at the bottom", () => {
    expect(arrange([{ id: "a" }, { id: "b" }], {}, {})).toEqual({
      a: box(0, 0, 12, 8),
      b: box(0, 8, 12, 8),
    });
  });

  it("places cards where the agent asked", () => {
    const got = arrange(
      [
        { id: "a", layout: box(0, 0, 6, 8) },
        { id: "b", layout: box(6, 0, 6, 8) },
      ],
      {},
      {},
    );
    expect(got).toEqual({ a: box(0, 0, 6, 8), b: box(6, 0, 6, 8) });
  });

  it("prefers the saved box over the agent layout", () => {
    const got = arrange([{ id: "a", layout: box(0, 0, 6, 8) }], { a: box(3, 0, 4, 5) }, {});
    expect(got.a).toEqual(box(3, 0, 4, 5));
  });

  it("keeps a redrawn card without layout where it is", () => {
    const got = arrange([{ id: "a" }, { id: "b" }], {}, { a: box(6, 0, 6, 4), b: box(0, 0, 6, 9) });
    expect(got).toEqual({ a: box(6, 0, 6, 4), b: box(0, 0, 6, 9) });
  });

  it("returns nothing for no surfaces", () => {
    expect(arrange([], { a: box(0, 0, 6, 4) }, {})).toEqual({});
  });

  it("ignores saved boxes of surfaces that are gone", () => {
    expect(Object.keys(arrange([{ id: "a" }], { gone: box(0, 0, 6, 4) }, {}))).toEqual(["a"]);
  });

  it("pushes an agent layout down below an overlapping saved box", () => {
    const got = arrange(
      [{ id: "a" }, { id: "b", layout: box(0, 0, 12, 4) }],
      { a: box(0, 0, 6, 4) },
      {},
    );
    expect(got).toEqual({ a: box(0, 0, 6, 4), b: box(0, 4, 12, 4) });
  });

  it("puts a new card below every placed card", () => {
    const got = arrange([{ id: "a", layout: box(0, 0, 6, 3) }, { id: "b" }], {}, {});
    expect(got.b).toEqual(box(0, 3, 12, 8));
  });
});

describe("compact", () => {
  it("pulls cards up into empty rows", () => {
    expect(compact({ a: box(0, 5, 6, 2), b: box(6, 9, 6, 2) })).toEqual({
      a: box(0, 0, 6, 2),
      b: box(6, 0, 6, 2),
    });
  });

  it("pushes the lower of two overlapping cards down", () => {
    expect(compact({ a: box(0, 0, 6, 4), b: box(3, 2, 6, 4) })).toEqual({
      a: box(0, 0, 6, 4),
      b: box(3, 4, 6, 4),
    });
  });

  it("settles a card at the same row after the card to its left", () => {
    expect(compact({ b: box(4, 0, 6, 4), a: box(0, 0, 6, 4) })).toEqual({
      a: box(0, 0, 6, 4),
      b: box(4, 4, 6, 4),
    });
  });

  it("keeps a pinned card in place and moves others around it", () => {
    const got = compact({ a: box(0, 0, 12, 4), b: box(0, 2, 12, 4) }, "b");
    expect(got).toEqual({ b: box(0, 2, 12, 4), a: box(0, 6, 12, 4) });
  });
});

describe("moveBox", () => {
  const start: Boxes = { a: box(0, 0, 6, 4), b: box(6, 0, 6, 4) };

  it("moves a card and pushes the card it lands on down", () => {
    const got = moveBox(start, "a", 6, 0);
    expect(got.a).toEqual(box(6, 0, 6, 4));
    expect(got.b).toEqual(box(6, 4, 6, 4));
  });

  it("keeps the card inside the grid", () => {
    expect(moveBox(start, "a", 10, -3).a).toEqual(box(6, 0, 6, 4));
    expect(moveBox(start, "a", -2, 0).a).toEqual(box(0, 0, 6, 4));
  });

  it("does not change the boxes it was given", () => {
    moveBox(start, "a", 6, 0);
    expect(start.a).toEqual(box(0, 0, 6, 4));
  });
});

describe("resizeBox", () => {
  const start: Boxes = { a: box(4, 0, 4, 4), b: box(0, 4, 12, 4) };

  it("resizes a card and pushes the card below it down", () => {
    const got = resizeBox(start, "a", 6, 6);
    expect(got.a).toEqual(box(4, 0, 6, 6));
    expect(got.b).toEqual(box(0, 6, 12, 4));
  });

  it("keeps the size inside the limits and the right edge", () => {
    expect(resizeBox(start, "a", 20, 50).a).toEqual(box(4, 0, 8, 40));
    expect(resizeBox(start, "a", 1, 1).a).toEqual(box(4, 0, 2, 2));
  });
});

describe("arrangeColumns", () => {
  it("arranges cards evenly into 2 or 3 columns while preserving heights", () => {
    const start: Boxes = {
      a: box(0, 0, 12, 4),
      b: box(0, 4, 12, 6),
      c: box(0, 10, 12, 4),
    };
    expect(arrangeColumns(["a", "b", "c"], 2, start)).toEqual({
      a: box(0, 0, 6, 4),
      b: box(6, 0, 6, 6),
      c: box(0, 4, 6, 4),
    });
    expect(arrangeColumns(["a", "b", "c"], 3, start)).toEqual({
      a: box(0, 0, 4, 4),
      b: box(4, 0, 4, 6),
      c: box(8, 0, 4, 4),
    });
  });
});

describe("parseLayouts", () => {
  it("reads valid boxes", () => {
    expect(parseLayouts('{"a":{"x":0,"y":3,"w":6,"h":4}}')).toEqual({ a: box(0, 3, 6, 4) });
  });

  it("drops boxes that do not fit the grid", () => {
    const raw = JSON.stringify({
      ok: box(0, 0, 12, 2),
      wide: box(6, 0, 7, 2),
      small: box(0, 0, 1, 2),
      tall: box(0, 0, 2, 41),
      frac: box(0.5, 0, 2, 2),
      neg: box(0, -1, 2, 2),
      text: { x: "0", y: 0, w: 2, h: 2 },
      none: null,
    });
    expect(parseLayouts(raw)).toEqual({ ok: box(0, 0, 12, 2) });
  });

  it("returns nothing for bad JSON or a non-object", () => {
    expect(parseLayouts(null)).toEqual({});
    expect(parseLayouts("{")).toEqual({});
    expect(parseLayouts("[]")).toEqual({});
    expect(parseLayouts("3")).toEqual({});
  });
});

describe("layout storage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("saves boxes per session and clears them", () => {
    writeLayouts("s1", { a: box(0, 0, 6, 4) });
    writeLayouts("s2", { b: box(6, 0, 6, 4) });
    expect(readLayouts("s1")).toEqual({ a: box(0, 0, 6, 4) });
    clearLayouts("s1");
    expect(readLayouts("s1")).toEqual({});
    expect(readLayouts("s2")).toEqual({ b: box(6, 0, 6, 4) });
  });

  it("does not throw when the storage cannot be used", () => {
    const fail = () => {
      throw new Error("denied");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(fail);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(fail);
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(fail);
    expect(readLayouts("s1")).toEqual({});
    expect(() => writeLayouts("s1", { a: box(0, 0, 6, 4) })).not.toThrow();
    expect(() => clearLayouts("s1")).not.toThrow();
  });
});
