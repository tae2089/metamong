import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  pending: [] as string[],
  decided: [] as string[],
  decide: (() => Promise.resolve()) as (name: string, enabled: boolean) => Promise<void>,
}));

vi.mock("./wails", () => ({
  pendingMCPServers: () => Promise.resolve([...fake.pending]),
  decideMCPServer: (name: string, enabled: boolean) => {
    fake.decided.push(`${name} ${enabled}`);
    return fake.decide(name, enabled);
  },
}));

import "./metamong-mcp-approval";
import type { MetamongMCPApproval } from "./metamong-mcp-approval";

async function mount(): Promise<MetamongMCPApproval> {
  const el = document.createElement("metamong-mcp-approval");
  document.body.append(el);
  await vi.waitFor(() => {
    if (el.shadowRoot?.querySelector("li, .error") == null) throw new Error("not loaded");
  });
  return el;
}

function row(el: MetamongMCPApproval, name: string): HTMLLIElement {
  const li = [...(el.shadowRoot?.querySelectorAll("li") ?? [])].find(
    (x) => x.querySelector(".name")?.textContent === name,
  );
  if (!li) throw new Error(`no row ${name}`);
  return li;
}

function press(li: HTMLElement, label: string) {
  const b = [...li.querySelectorAll("button")].find((x) => x.textContent?.trim() === label);
  if (!b) throw new Error(`no button ${label}`);
  b.click();
}

describe("metamong-mcp-approval", () => {
  beforeEach(() => {
    fake.pending = ["alpha", "beta"];
    fake.decided = [];
    fake.decide = () => Promise.resolve();
  });
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("lists the servers without a decision", async () => {
    const el = await mount();
    expect(row(el, "alpha")).toBeTruthy();
    expect(row(el, "beta")).toBeTruthy();
  });

  it("stores each decision and reports done when none is left", async () => {
    const el = await mount();
    const done = vi.fn();
    el.addEventListener("mcp-approval-done", done);
    press(row(el, "alpha"), "허용");
    await vi.waitFor(() => expect(() => row(el, "alpha")).toThrow());
    expect(fake.decided).toEqual(["alpha true"]);
    expect(done).not.toHaveBeenCalled();
    press(row(el, "beta"), "허용 안 함");
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(fake.decided).toEqual(["alpha true", "beta false"]);
  });

  it("keeps a server and shows the failure when its decision fails", async () => {
    fake.decide = () => Promise.reject(new Error("disk full"));
    const el = await mount();
    press(row(el, "alpha"), "허용");
    await vi.waitFor(() => expect(el.shadowRoot?.querySelector('[role="alert"]')).toBeTruthy());
    expect(row(el, "alpha")).toBeTruthy();
  });

  it("reads the list again after a failed decision", async () => {
    const el = await mount();
    fake.pending = ["beta"];
    fake.decide = () =>
      Promise.reject(new Error("unknown mcp server", { cause: { code: "unknown_mcp_server" } }));
    press(row(el, "alpha"), "허용");
    await vi.waitFor(() => expect(() => row(el, "alpha")).toThrow());
    expect(row(el, "beta")).toBeTruthy();
    expect(el.shadowRoot?.querySelector('[role="alert"]')).toBeTruthy();
  });

  it("draws a server name as text", async () => {
    fake.pending = ["<img src=x>"];
    const el = await mount();
    expect(el.shadowRoot?.querySelector("img")).toBeNull();
    expect(row(el, "<img src=x>")).toBeTruthy();
  });
});
