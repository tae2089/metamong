import { afterEach, describe, expect, it } from "vitest";
import { MetamongTimeline } from "./metamong-timeline";

describe("metamong-timeline", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  async function mount(payload: unknown): Promise<MetamongTimeline> {
    const el = new MetamongTimeline();
    el.payload = payload;
    document.body.append(el);
    await el.updateComplete;
    return el;
  }

  it("renders list milestones, group filters, and toggles gantt view", async () => {
    const el = await mount({
      items: [
        {
          id: "t1",
          title: "Deploy v1.2",
          start: "2026-12-01",
          end: "2026-12-04",
          group: "Release",
          status: "done",
          description: "Rolled out cleanly",
        },
        {
          id: "t2",
          title: "DB Migration",
          start: "2026-12-03",
          end: "2026-12-07",
          group: "Infra",
          status: "active",
        },
      ],
    });

    expect(el.shadowRoot?.querySelectorAll(".tl-item").length).toBe(2);

    const infraPill = Array.from(el.shadowRoot?.querySelectorAll(".tl-pill") ?? []).find((b) =>
      b.textContent?.includes("Infra"),
    ) as HTMLButtonElement;
    infraPill.click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelectorAll(".tl-item").length).toBe(1);

    const allPill = el.shadowRoot?.querySelector(".tl-pill") as HTMLButtonElement;
    allPill.click();
    const ganttBtn = el.shadowRoot?.querySelector('[data-view="gantt"]') as HTMLButtonElement;
    ganttBtn.click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelectorAll(".tl-gantt-bar").length).toBe(2);
  });

  it("handles empty or malformed payloads gracefully", async () => {
    const emptyEl = await mount({ items: [] });
    expect(emptyEl.shadowRoot?.querySelector(".tl-empty")).not.toBeNull();

    const badEl = await mount(null);
    expect(badEl.shadowRoot?.querySelector(".tl-empty")).not.toBeNull();
  });
});
