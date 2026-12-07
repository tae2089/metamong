import { describe, expect, it } from "vitest";
import { prepareSpec } from "./vega";

const bars = {
  data: { values: [{ a: "x", b: 1 }] },
  mark: "bar",
  encoding: { x: { field: "a" }, y: { field: "b", type: "quantitative" } },
};

describe("prepareSpec", () => {
  it("passes a spec with inline values", () => {
    expect(prepareSpec(bars)).toEqual({ spec: bars });
  });

  it.each([null, "spec", 3, [bars]])("refuses a payload that is not an object: %j", (payload) => {
    expect(prepareSpec(payload)).toHaveProperty("error");
  });

  it.each([
    ["top-level data", { ...bars, data: { url: "https://example.com/d.csv" } }],
    ["a layer", { layer: [{ ...bars, data: { url: "d.json" } }] }],
    [
      "a lookup",
      {
        ...bars,
        transform: [{ lookup: "a", from: { data: { url: "d.json" }, key: "a" } }],
      },
    ],
    ["an image mark", { ...bars, mark: "image", encoding: { url: { value: "https://x/i.png" } } }],
  ])("refuses a url in %s", (_, spec) => {
    const r = prepareSpec(spec);
    expect(r).toHaveProperty("error");
    expect("error" in r && r.error).toContain("URL");
  });

  it("refuses a url field even inside inline values, and names the key", () => {
    // Vega reads a url field in some places, so the check does not trust any.
    const r = prepareSpec({ ...bars, data: { values: [{ url: "/home", hits: 3 }] } });

    expect("error" in r && r.error).toContain("`url`");
  });

  it("drops usermeta so the spec cannot change embed options", () => {
    const spec = { ...bars, usermeta: { embedOptions: { actions: true } } };

    const r = prepareSpec(spec);

    expect(r).toEqual({ spec: bars });
    expect(spec.usermeta).toBeDefined();
  });
});
