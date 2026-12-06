import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModStatusView } from "./wails";

const listMods = vi.fn<() => Promise<ModStatusView[]>>();
const listModOperations = vi.fn<() => Promise<string[]>>();
const promoteCardToMod = vi.fn(async () => ({}) as ModStatusView);
const approveAndEnableMod = vi.fn(async () => {});
const setModEnabled = vi.fn(async () => {});
const refreshModNow = vi.fn(async () => {});
const deleteMod = vi.fn(async () => {});

vi.mock("./wails", () => ({
  listMods: () => listMods(),
  listModOperations: () => listModOperations(),
  promoteCardToMod: (...args: unknown[]) => promoteCardToMod(...(args as [])),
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

  it("promotes a card into a declarative mod and approves it", async () => {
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

  it("renders approval button for unapproved mod and calls approveAndEnableMod", async () => {
    listMods.mockResolvedValue([
      {
        mod: {
          id: "daily_sales",
          title: "Daily Sales",
          kind: "vega-lite",
          template: "{}",
          operation: "sales.daily",
          interval_seconds: 10,
          approved: false,
          enabled: false,
          created_at: "2026-12-06T00:00:00Z",
        },
        running: false,
      },
    ]);

    const el = new MetamongMods();
    el.sessionId = "s1";
    document.body.append(el);
    await el.updateComplete;
    await Promise.resolve();
    await el.updateComplete;

    const approveBtn = el.shadowRoot?.querySelector(
      ".mod-actions .btn-primary",
    ) as HTMLButtonElement;
    expect(approveBtn?.textContent?.trim()).toContain("Approve");
    approveBtn.click();
    await Promise.resolve();

    expect(approveAndEnableMod).toHaveBeenCalledWith("s1", "daily_sales");
  });
});
