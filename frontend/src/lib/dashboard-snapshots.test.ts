import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildDashboardHtmlReport,
  deleteDashboardSnapshot,
  readDashboardSnapshots,
  saveDashboardSnapshot,
} from "./dashboard-snapshots";
import type { Surface } from "./wails";

describe("dashboard-snapshots", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("saves, reads, and deletes snapshots while excluding custom-mod and waiting forms", () => {
    const cards: Surface[] = [
      { id: "c1", kind: "markdown", title: "Note", payload: { content: "hi" }, revision: 1 },
      { id: "c2", kind: "custom-mod", title: "Mod", payload: {}, revision: 1 },
      { id: "c3", kind: "a2ui", title: "Form", payload: [], revision: 1, input: "waiting" },
    ];
    const { snapshot, saved } = saveDashboardSnapshot("Morning view", cards, {
      c1: { x: 0, y: 0, w: 6, h: 4 },
    });
    expect(saved).toBe(true);
    expect(snapshot.surfaces).toHaveLength(1);
    expect(snapshot.surfaces[0].id).toBe("c1");
    expect(readDashboardSnapshots()).toHaveLength(1);

    deleteDashboardSnapshot(snapshot.id);
    expect(readDashboardSnapshots()).toHaveLength(0);
  });

  it("reports saved: false when localStorage throws QuotaExceededError", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {},
      clear: () => {},
    });
    const { saved } = saveDashboardSnapshot(
      "Too big",
      [{ id: "c1", kind: "markdown", title: "Note", payload: { content: "hi" }, revision: 1 }],
      {},
    );
    expect(saved).toBe(false);
  });

  it("builds an escaped HTML report and embeds vega-lite SVG as an inert base64 img", () => {
    const html = buildDashboardHtmlReport("Q4 <Report>", [
      {
        surface: {
          id: "m1",
          kind: "markdown",
          title: "Summary",
          payload: { content: "<b>safe</b>" },
          revision: 1,
        },
        displayTitle: "Summary <1>",
      },
      {
        surface: {
          id: "v1",
          kind: "vega-lite",
          title: "Trend",
          payload: { mark: "line" },
          revision: 1,
        },
        displayTitle: "Trend",
        renderedSvg: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      },
    ]);
    expect(html).toContain("Q4 &lt;Report&gt;");
    expect(html).toContain("Summary &lt;1&gt;");
    expect(html).toContain("&lt;b&gt;safe&lt;/b&gt;");
    expect(html).toContain('<img class="chart-img" alt="Trend" src="data:image/svg+xml;base64,');
    expect(html).not.toContain("<script>");
  });
});
