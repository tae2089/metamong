import { beforeEach, describe, expect, it } from "vitest";
import {
  deleteDashboardTemplate,
  formatTemplatePrompt,
  readDashboardTemplates,
  saveDashboardTemplate,
} from "./dashboard-templates";

describe("dashboard-templates", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("saves, reads, and deletes dashboard templates", () => {
    const saved = saveDashboardTemplate("Weekly Ops", [
      { id: "kpi_1", title: "Active Users", kind: "kpi", box: { x: 0, y: 0, w: 4, h: 4 } },
      { id: "rev_chart", title: "Revenue", kind: "vega-lite", box: { x: 4, y: 0, w: 8, h: 6 } },
    ]);
    expect(saved.name).toBe("Weekly Ops");
    expect(readDashboardTemplates()).toHaveLength(1);
    expect(readDashboardTemplates()[0].cards).toHaveLength(2);

    deleteDashboardTemplate(saved.id);
    expect(readDashboardTemplates()).toEqual([]);
  });

  it("formats a template into a structured prompt for recreating the dashboard", () => {
    const tpl = saveDashboardTemplate("Sales Overview", [
      { id: "kpi", title: "MRR", kind: "kpi", box: { x: 0, y: 0, w: 6, h: 4 } },
      { id: "tbl", title: "Top Deals", kind: "table", box: { x: 6, y: 0, w: 6, h: 8 } },
    ]);
    const prompt = formatTemplatePrompt(tpl);
    expect(prompt).toContain("Sales Overview");
    expect(prompt).toContain("MRR");
    expect(prompt).toContain("kpi");
    expect(prompt).toContain("Top Deals");
    expect(prompt).toContain("table");
  });
});
