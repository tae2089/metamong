import { afterEach, describe, expect, it } from "vitest";
import { MetamongChecklist } from "./metamong-checklist";

describe("metamong-checklist", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  async function mount(payload: unknown): Promise<MetamongChecklist> {
    const el = new MetamongChecklist();
    el.payload = payload;
    document.body.append(el);
    await el.updateComplete;
    return el;
  }

  it("renders progress, toggles checkboxes, filters, and emits metamong-payload-edit", async () => {
    const edits: unknown[] = [];
    const el = await mount({
      items: [
        { id: "1", text: "Run migrations", checked: true, group: "Pre-deploy" },
        {
          id: "2",
          text: "Verify health",
          checked: false,
          group: "Post-deploy",
          note: "Check /healthz",
        },
      ],
    });
    el.addEventListener("metamong-payload-edit", (e) => {
      edits.push((e as CustomEvent<{ payload: unknown }>).detail.payload);
    });

    expect(el.shadowRoot?.querySelector(".cl-progress-text")?.textContent).toContain("1 / 2");

    const checkboxes = el.shadowRoot?.querySelectorAll(
      'input[type="checkbox"]',
    ) as NodeListOf<HTMLInputElement>;
    checkboxes[1].click();
    await el.updateComplete;

    expect(el.shadowRoot?.querySelector(".cl-progress-text")?.textContent).toContain("2 / 2");
    expect(edits.length).toBe(1);

    const remainingBtn = el.shadowRoot?.querySelector(
      '[data-filter="remaining"]',
    ) as HTMLButtonElement;
    remainingBtn.click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelectorAll(".cl-item").length).toBe(0);
  });

  it("handles malformed payload gracefully", async () => {
    const el = await mount("bad");
    expect(el.shadowRoot?.querySelector(".cl-empty")).not.toBeNull();
  });
});
