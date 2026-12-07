import { afterEach, describe, expect, it } from "vitest";
import { MetamongCalendar } from "./metamong-calendar";

describe("metamong-calendar", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  async function mount(payload: unknown): Promise<MetamongCalendar> {
    const el = new MetamongCalendar();
    el.payload = payload;
    document.body.append(el);
    await el.updateComplete;
    return el;
  }

  it("renders month grid with events, selects day details, and navigates months", async () => {
    const el = await mount({
      month: "2026-12",
      events: [
        {
          id: "e1",
          title: "v0.2 Release",
          date: "2026-12-15",
          time: "14:00",
          category: "Release",
          description: "Ship desktop DMG",
        },
      ],
    });

    expect(el.shadowRoot?.querySelector(".cal-month-label")?.textContent).toBe("2026-12");
    expect(el.shadowRoot?.textContent).toContain("v0.2 Release");

    const day15 = el.shadowRoot?.querySelector('[data-date="2026-12-15"]') as HTMLElement;
    day15.click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".cal-details")?.textContent).toContain("Ship desktop DMG");

    const nextBtn = el.shadowRoot?.querySelector('[data-action="next-month"]') as HTMLButtonElement;
    nextBtn.click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".cal-month-label")?.textContent).toBe("2027-01");
  });

  it("handles malformed payload gracefully", async () => {
    const el = await mount(null);
    expect(el.shadowRoot?.querySelector(".cal-empty")).not.toBeNull();
  });
});
