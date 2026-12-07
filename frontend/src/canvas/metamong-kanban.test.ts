import { afterEach, describe, expect, it } from "vitest";
import { MetamongKanban } from "./metamong-kanban";

describe("metamong-kanban", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  async function mount(payload: unknown): Promise<MetamongKanban> {
    const el = new MetamongKanban();
    el.payload = payload;
    document.body.append(el);
    await el.updateComplete;
    return el;
  }

  it("renders columns, cards, priority badges, and filters by search/priority", async () => {
    const el = await mount({
      columns: [
        {
          id: "todo",
          title: "To Do",
          cards: [
            { id: "c1", title: "Fix auth bug", priority: "high", tag: "backend", assignee: "Kim" },
            { id: "c2", title: "Update docs", priority: "low", tag: "docs" },
          ],
        },
        {
          id: "done",
          title: "Done",
          cards: [{ id: "c3", title: "Setup CI", priority: "medium" }],
        },
      ],
    });

    expect(el.shadowRoot?.querySelectorAll(".kb-col").length).toBe(2);
    expect(el.shadowRoot?.querySelectorAll(".kb-card").length).toBe(3);

    const search = el.shadowRoot?.querySelector('input[type="search"]') as HTMLInputElement;
    search.value = "auth";
    search.dispatchEvent(new Event("input"));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelectorAll(".kb-card").length).toBe(1);

    search.value = "";
    search.dispatchEvent(new Event("input"));
    const select = el.shadowRoot?.querySelector("select.kb-select") as HTMLSelectElement;
    select.value = "high";
    select.dispatchEvent(new Event("change"));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelectorAll(".kb-card").length).toBe(1);
  });

  it("moves cards between columns via move buttons and toggles expanded mode", async () => {
    const el = await mount({
      columns: [
        { id: "todo", title: "To Do", cards: [{ id: "c1", title: "Task A" }] },
        { id: "doing", title: "Doing", cards: [] },
      ],
    });

    const moveRight = el.shadowRoot?.querySelector(
      '[data-action="move-right"]',
    ) as HTMLButtonElement;
    moveRight.click();
    await el.updateComplete;

    const cols = el.shadowRoot?.querySelectorAll(".kb-col");
    expect(cols?.[0]?.querySelectorAll(".kb-card").length).toBe(0);
    expect(cols?.[1]?.querySelectorAll(".kb-card").length).toBe(1);

    const expandBtn = el.shadowRoot?.querySelector('[data-action="expand"]') as HTMLButtonElement;
    expandBtn.click();
    await el.updateComplete;
    expect(el.classList.contains("expanded")).toBe(true);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await el.updateComplete;
    expect(el.classList.contains("expanded")).toBe(false);
  });

  it("handles malformed payload gracefully", async () => {
    const el = await mount("invalid");
    expect(el.shadowRoot?.querySelector(".kb-empty")).not.toBeNull();
  });
});
