import { afterEach, describe, expect, it } from "vitest";
import { MetamongKpi } from "./metamong-kpi";

describe("metamong-kpi", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  async function mount(payload: unknown): Promise<MetamongKpi> {
    const el = new MetamongKpi();
    el.payload = payload;
    document.body.append(el);
    await el.updateComplete;
    return el;
  }

  it("renders KPI items with value, unit, delta trend, status dot, and sparkline", async () => {
    const el = await mount({
      columns: 3,
      items: [
        {
          label: "Active Users",
          value: 14200,
          unit: "users",
          delta: "+12.4%",
          trend: "up",
          status: "ok",
          sparkline: [10, 12, 11, 15, 18],
          subtitle: "vs last 7d",
        },
        {
          label: "Error Rate",
          value: "1.8%",
          delta: "-0.3%",
          trend: "down",
          status: "warn",
        },
      ],
    });

    const tiles = el.shadowRoot?.querySelectorAll(".kpi-tile");
    expect(tiles?.length).toBe(2);
    expect(tiles?.[0]?.textContent).toContain("Active Users");
    expect(tiles?.[0]?.textContent).toContain("14,200");
    expect(tiles?.[0]?.textContent).toContain("users");
    expect(tiles?.[0]?.textContent).toContain("+12.4%");
    expect(tiles?.[0]?.querySelector("svg.kpi-spark polyline")).not.toBeNull();
    expect(tiles?.[0]?.querySelector('.kpi-dot[data-status="ok"]')).not.toBeNull();
    expect(tiles?.[1]?.querySelector('.kpi-dot[data-status="warn"]')).not.toBeNull();
  });

  it("handles empty or malformed payloads gracefully", async () => {
    const emptyEl = await mount({ items: [] });
    expect(emptyEl.shadowRoot?.querySelector(".kpi-empty")).not.toBeNull();

    const badEl = await mount("invalid");
    expect(badEl.shadowRoot?.querySelector(".kpi-empty")).not.toBeNull();
  });
});
