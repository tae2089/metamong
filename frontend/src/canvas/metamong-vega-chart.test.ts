import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Options = {
  loader: { load: (uri: string) => Promise<unknown>; sanitize: (uri: string) => Promise<unknown> };
};
type Embed = (
  el: HTMLElement,
  spec: { mark?: unknown },
  opts: Options,
) => Promise<{ finalize: () => void }>;

// happy-dom cannot lay out Vega's SVG, so vega-embed draws a marker instead.
const fake = vi.hoisted(() => ({
  embed: (async () => ({ finalize: () => {} })) as Embed,
  options: [] as Options[],
}));

vi.mock("vega-embed", () => ({
  default: (el: HTMLElement, spec: { mark?: unknown }, opts: Options) => {
    fake.options.push(opts);
    return fake.embed(el, spec, opts);
  },
}));
vi.mock("vega", () => ({
  loader: () => ({ load: () => Promise.resolve(""), sanitize: () => Promise.resolve({}) }),
}));

import "./metamong-vega-chart";
import type { MetamongVegaChart } from "./metamong-vega-chart";

function drawMarker(el: HTMLElement, spec: { mark?: unknown }) {
  const svg = document.createElement("svg");
  svg.setAttribute("data-mark", String(spec.mark));
  el.replaceChildren(svg);
  // A finalized view keeps its SVG but no longer responds.
  return { finalize: () => svg.setAttribute("data-finalized", "") };
}

/** The marks of the live charts the user sees, in order. */
function drawn(el: MetamongVegaChart): string {
  const live = el.shadowRoot?.querySelectorAll("svg:not([data-finalized])") ?? [];
  return [...live].map((svg) => svg.getAttribute("data-mark")).join(",");
}

async function mount(spec: unknown): Promise<MetamongVegaChart> {
  const el = document.createElement("metamong-vega-chart");
  el.spec = spec;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

describe("metamong-vega-chart", () => {
  beforeEach(() => {
    fake.embed = async (el, spec) => drawMarker(el, spec);
    fake.options = [];
  });
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("draws the chart again when it is moved to another place", async () => {
    const el = await mount({ mark: "bar" });
    await vi.waitFor(() => expect(drawn(el)).toBe("bar"));

    const other = document.createElement("div");
    document.body.append(other);
    other.append(el);

    await vi.waitFor(() => expect(drawn(el)).toBe("bar"));
  });

  it("keeps only the latest spec when an older draw finishes late", async () => {
    let finishOld!: () => void;
    fake.embed = (el, spec) =>
      spec.mark === "old"
        ? new Promise((r) => (finishOld = () => r(drawMarker(el, spec))))
        : Promise.resolve(drawMarker(el, spec));
    const el = await mount({ mark: "old" });
    await vi.waitFor(() => expect(finishOld).toBeDefined());

    el.spec = { mark: "new" };
    await vi.waitFor(() => expect(drawn(el)).toBe("new"));
    finishOld();
    await new Promise((r) => setTimeout(r));

    expect(drawn(el)).toBe("new");
  });

  it("gives vega-embed a loader that loads nothing", async () => {
    await mount({ mark: "bar" });
    await vi.waitFor(() => expect(fake.options).toHaveLength(1));

    const loader = fake.options[0]?.loader;
    if (!loader) throw new Error("no loader given");
    await expect(loader.load("https://example.com/d.csv")).rejects.toThrow();
    await expect(loader.sanitize("https://example.com")).rejects.toThrow();
  });
});
