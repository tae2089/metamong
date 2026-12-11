import { describe, expect, it } from "vitest";
import { exportSurfaceContent, formatCardReference } from "./card-export";
import type { Surface } from "./wails";

function makeSurface(partial: Partial<Surface>): Surface {
  return {
    id: "card_1",
    kind: "markdown",
    title: "Test Card",
    payload: {},
    revision: 1,
    ...partial,
  };
}

describe("card-export", () => {
  it("exports data-table payload as RFC 4180 CSV", () => {
    const s = makeSurface({
      id: "sales",
      kind: "table",
      title: "Monthly Sales",
      payload: {
        columns: [
          { key: "region", label: "Region" },
          { key: "note", label: "Note" },
          { key: "amount", label: "Amount" },
        ],
        rows: [
          { region: "Seoul", note: 'Has, "quotes"', amount: 1200 },
          { region: "Busan", note: "Line1\nLine2", amount: 800 },
        ],
      },
    });
    const out = exportSurfaceContent(s);
    expect(out.ext).toBe("csv");
    expect(out.mime).toBe("text/csv;charset=utf-8");
    expect(out.filename).toBe("monthly_sales.csv");
    expect(out.text).toBe(
      'Region,Note,Amount\nSeoul,"Has, ""quotes""",1200\nBusan,"Line1\nLine2",800',
    );
  });

  it("exports markdown card as raw markdown text", () => {
    const s = makeSurface({
      kind: "markdown",
      title: "Weekly Summary",
      payload: { content: "# Hello\n\n- item 1" },
    });
    const out = exportSurfaceContent(s);
    expect(out.ext).toBe("md");
    expect(out.text).toBe("# Hello\n\n- item 1");
  });

  it("exports mermaid card as mermaid diagram code", () => {
    const s = makeSurface({
      kind: "mermaid",
      title: "Flow",
      payload: { code: "graph TD\n  A --> B" },
    });
    const out = exportSurfaceContent(s);
    expect(out.ext).toBe("mmd");
    expect(out.text).toBe("graph TD\n  A --> B");
  });

  it("exports logs card as newline-delimited log entries", () => {
    const s = makeSurface({
      kind: "logs",
      title: "App Logs",
      payload: {
        entries: [
          { timestamp: "10:00", level: "info", message: "Started" },
          { timestamp: "10:01", level: "error", message: "Boom" },
        ],
      },
    });
    const out = exportSurfaceContent(s);
    expect(out.ext).toBe("log");
    expect(out.text).toBe("10:00 [info] Started\n10:01 [error] Boom");
  });

  it("exports vega-lite SVG when an SVG string is provided, otherwise JSON spec", () => {
    const s = makeSurface({
      kind: "vega-lite",
      title: "Revenue Chart",
      payload: { mark: "bar", data: { values: [{ a: 1 }] } },
    });
    const withSvg = exportSurfaceContent(s, "<svg><rect/></svg>");
    expect(withSvg.ext).toBe("svg");
    expect(withSvg.mime).toBe("image/svg+xml;charset=utf-8");
    expect(withSvg.text).toBe("<svg><rect/></svg>");

    const withoutSvg = exportSurfaceContent(s);
    expect(withoutSvg.ext).toBe("json");
    expect(JSON.parse(withoutSvg.text)).toEqual(s.payload);
  });

  it("formats a concise card reference for chat prompts", () => {
    const s = makeSurface({
      id: "rev_chart",
      kind: "vega-lite",
      title: "Revenue",
      page: "Overview",
    });
    expect(formatCardReference(s, "Q4 Revenue")).toBe(
      "[Card: Q4 Revenue | id=rev_chart | kind=vega-lite | page=Overview]",
    );
  });
});
