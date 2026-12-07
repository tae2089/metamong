import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModStatusView } from "../lib/wails";

const listMods = vi.fn<() => Promise<ModStatusView[]>>();
const listModOperations = vi.fn<() => Promise<string[]>>();
const promoteCardToMod = vi.fn(async () => ({}) as ModStatusView);
const saveCustomMod = vi.fn(async () => ({}) as ModStatusView);
const approveAndEnableMod = vi.fn(async () => {});
const setModEnabled = vi.fn(async () => {});
const refreshModNow = vi.fn(async () => {});
const deleteMod = vi.fn(async () => {});

vi.mock("../lib/wails", () => ({
  listMods: () => listMods(),
  listModOperations: () => listModOperations(),
  promoteCardToMod: (...args: unknown[]) => promoteCardToMod(...(args as [])),
  saveCustomMod: (...args: unknown[]) => saveCustomMod(...(args as [])),
  approveAndEnableMod: (...args: unknown[]) => approveAndEnableMod(...(args as [])),
  setModEnabled: (...args: unknown[]) => setModEnabled(...(args as [])),
  refreshModNow: (...args: unknown[]) => refreshModNow(...(args as [])),
  deleteMod: (...args: unknown[]) => deleteMod(...(args as [])),
  onModChanged: vi.fn(() => () => {}),
}));

const { MetamongMods } = await import("./metamong-mods");

describe("metamong-mods", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listMods.mockResolvedValue([]);
    listModOperations.mockResolvedValue(["sales.daily"]);
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("promotes a card into a declarative mod", async () => {
    const el = new MetamongMods();
    el.sessionId = "s1";
    el.promoteTarget = { sessionId: "s1", surfaceId: "sales_card", title: "Daily Sales" };
    document.body.append(el);
    await el.updateComplete;
    await Promise.resolve();
    await el.updateComplete;

    const form = el.shadowRoot?.querySelector("form") as HTMLFormElement;
    expect(form).not.toBeNull();
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await Promise.resolve();

    expect(promoteCardToMod).toHaveBeenCalledWith(
      "s1",
      "sales_card",
      "sales_card",
      "Daily Sales",
      "sales.daily",
      {},
      "",
      10,
    );
  });

  it("shows code diff for an unapproved custom mod and approves it", async () => {
    listMods.mockResolvedValue([
      {
        mod: {
          id: "kanban",
          type: "custom",
          title: "Kanban Board",
          kind: "custom-mod",
          code: "<div>v2</div>",
          interval_seconds: 10,
          approved: false,
          enabled: false,
          created_at: "2026-12-06T00:00:00Z",
        },
        running: false,
        needs_approval: true,
        pending_diff: [
          { kind: "del", text: "<div>v1</div>" },
          { kind: "add", text: "<div>v2</div>" },
        ],
      },
    ]);

    const el = new MetamongMods();
    el.sessionId = "s1";
    document.body.append(el);
    await el.updateComplete;
    await Promise.resolve();
    await el.updateComplete;

    expect(el.shadowRoot?.textContent).toContain("<div>v1</div>");
    expect(el.shadowRoot?.textContent).toContain("<div>v2</div>");

    const approveBtn = el.shadowRoot?.querySelector(
      ".mod-actions .btn-primary",
    ) as HTMLButtonElement;
    expect(approveBtn?.textContent?.trim()).toContain("승인");
    approveBtn.click();
    await Promise.resolve();

    expect(approveAndEnableMod).toHaveBeenCalledWith("s1", "kanban");
  });

  it("populates custom mod editor fields when clicking a starter template", async () => {
    const el = new MetamongMods();
    el.sessionId = "s1";
    document.body.append(el);
    await el.updateComplete;
    await Promise.resolve();
    await el.updateComplete;

    const newBtn = el.shadowRoot?.querySelector(
      ".header-actions .btn-primary",
    ) as HTMLButtonElement;
    newBtn.click();
    await el.updateComplete;

    const tplBtn = el.shadowRoot?.querySelector('[data-template="pr_inbox"]') as HTMLButtonElement;
    expect(tplBtn).not.toBeNull();
    tplBtn.click();
    await el.updateComplete;

    const idInput = el.shadowRoot?.querySelector(
      'input[placeholder="e.g. live_kanban"]',
    ) as HTMLInputElement;
    expect(idInput.value).toBe("pr_inbox");
    const textarea = el.shadowRoot?.querySelector("textarea") as HTMLTextAreaElement;
    expect(textarea.value).toContain("Filter PRs / issues...");
  });
});
