import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "./wails";

vi.mock("./wails", () => ({
  onChatMessages: () => () => undefined,
  onPermissionsChanged: () => () => undefined,
  listPermissions: () => Promise.resolve([]),
  setChatPermissions: () => Promise.resolve(),
  sendMessage: () => Promise.resolve(),
}));
// The terminal and canvas have their own tests; here they are empty elements.
vi.mock("./metamong-terminal", () => ({}));
vi.mock("./metamong-canvas", () => ({}));

import "./metamong-session";
import type { MetamongSession } from "./metamong-session";

function info(over: Partial<SessionInfo> = {}): SessionInfo {
  return { session_id: "s1", title: "새 세션", status: "idle", warnings: [], ...over };
}

async function mount(i: SessionInfo = info()): Promise<MetamongSession> {
  const el = document.createElement("metamong-session");
  el.info = i;
  el.active = true;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

function button(el: MetamongSession, label: string): HTMLButtonElement {
  const b = [...(el.shadowRoot?.querySelectorAll("button") ?? [])].find((x) =>
    x.textContent?.trim().includes(label),
  );
  if (!b) throw new Error(`no button "${label}"`);
  return b;
}

/** The view toggle the user sees as pressed. */
function view(el: MetamongSession): string {
  const pressed = el.shadowRoot?.querySelector('[aria-label="보기"] [aria-pressed="true"]');
  return pressed?.textContent?.trim() ?? "";
}

function text(el: MetamongSession): string {
  return el.shadowRoot?.textContent ?? "";
}

/** The panel head's reopen button, or null when it is not there. */
function reopenButton(el: MetamongSession): HTMLButtonElement | null {
  return (
    el.shadowRoot?.querySelector<HTMLButtonElement>(
      '.panel-head button[aria-label="세션 다시 열기"]',
    ) ?? null
  );
}

describe("metamong-session", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("starts in the terminal view", async () => {
    const el = await mount();

    expect(view(el)).toBe("터미널");
  });

  it("restores the chat view when Go still owns pending chat permissions", async () => {
    const el = await mount(info({ status: "blocked", chat_permissions: true }));

    expect(view(el)).toBe("대화");
  });

  it("switches to the conversation view", async () => {
    const el = await mount();

    button(el, "대화").click();
    await vi.waitFor(() => expect(view(el)).toBe("대화"));

    expect(view(el)).toBe("대화");
  });

  it("switches back to the terminal when the chat asks to confirm there", async () => {
    const el = await mount(info({ status: "blocked" }));
    button(el, "대화").click();
    await vi.waitFor(() => expect(view(el)).toBe("대화"));

    const chat = el.shadowRoot?.querySelector("metamong-chat");
    await chat?.updateComplete;
    const confirm = [...(chat?.shadowRoot?.querySelectorAll("button") ?? [])].find((b) =>
      b.textContent?.includes("터미널"),
    );
    confirm?.click();
    await vi.waitFor(() => expect(view(el)).toBe("터미널"));
  });

  it("hides the agent panel but keeps its views mounted when the panel is closed", async () => {
    const el = await mount();
    el.panelOpen = false;
    await el.updateComplete;

    const panel = el.shadowRoot?.querySelector<HTMLElement>('[aria-label="에이전트 패널"]');
    expect(panel?.hidden).toBe(true);
    // Hidden views still receive terminal output and chat messages.
    expect(panel?.querySelector("metamong-terminal")).not.toBeNull();
    expect(panel?.querySelector("metamong-chat")).not.toBeNull();
    expect(el.shadowRoot?.querySelector<HTMLElement>("metamong-canvas")?.hidden).toBe(false);
  });

  it("does not activate the terminal while the panel is closed", async () => {
    const el = await mount();
    el.panelOpen = false;
    await el.updateComplete;

    const terminal = el.shadowRoot?.querySelector("metamong-terminal") as
      (HTMLElement & { active?: boolean }) | null;
    expect(terminal?.active).toBe(false);
  });

  it("activates the terminal again when the panel opens", async () => {
    const el = await mount();
    el.panelOpen = false;
    await el.updateComplete;
    el.panelOpen = true;
    await el.updateComplete;

    const terminal = el.shadowRoot?.querySelector("metamong-terminal") as
      (HTMLElement & { active?: boolean }) | null;
    expect(terminal?.active).toBe(true);
  });

  it("shows the agent panel by default", async () => {
    const el = await mount();

    const panel = el.shadowRoot?.querySelector<HTMLElement>('[aria-label="에이전트 패널"]');
    expect(panel?.hidden).toBe(false);
  });

  it("sizes the agent panel to the given width", async () => {
    const el = await mount();
    el.panelWidth = 600;
    await el.updateComplete;

    const panel = el.shadowRoot?.querySelector<HTMLElement>('[aria-label="에이전트 패널"]');
    expect(panel?.getAttribute("style")).toContain("600px");
  });

  it("asks to resize the panel with the arrow keys on its edge", async () => {
    const el = await mount();
    el.panelWidth = 400;
    await el.updateComplete;
    const widths: number[] = [];
    el.addEventListener("panel-resize", (e) => widths.push((e as CustomEvent<number>).detail));
    const edge = el.shadowRoot?.querySelector<HTMLElement>('[role="separator"]');

    edge?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    edge?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));

    expect(edge?.getAttribute("aria-label")).toBe("패널 크기");
    expect(widths).toEqual([416, 384]);
  });

  it("hides the panel edge while the panel is closed", async () => {
    const el = await mount();
    el.panelOpen = false;
    await el.updateComplete;

    expect(el.shadowRoot?.querySelector<HTMLElement>('[role="separator"]')?.hidden).toBe(true);
  });

  it("leaves settings file warnings to the notices", async () => {
    const el = await mount(info({ warnings: [".mcp.json"] }));

    expect(text(el)).not.toContain(".mcp.json");
    expect(el.shadowRoot?.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows no exit bar for an exited session", async () => {
    const el = await mount(info({ status: "exited" }));

    expect(text(el)).not.toContain("세션이 종료되었습니다");
    expect(() => button(el, "다시 열기")).toThrow();
  });

  it("asks to reopen an exited session from the panel head", async () => {
    const el = await mount(info({ status: "exited" }));
    let asked = 0;
    el.addEventListener("reopen", () => asked++);

    reopenButton(el)?.click();

    expect(asked).toBe(1);
  });

  it("offers no reopen in the panel head while the agent runs", async () => {
    const el = await mount(info({ status: "working" }));

    expect(reopenButton(el)).toBeNull();
  });

  it("returns to the terminal view when an exited session is reopened", async () => {
    const el = await mount(info({ status: "exited" }));
    button(el, "대화").click();
    await el.updateComplete;

    el.info = info({ status: "idle" });
    await el.updateComplete;

    expect(view(el)).toBe("터미널");
  });

  it("keeps the chosen view while a running session changes status", async () => {
    const el = await mount(info({ status: "idle" }));
    button(el, "대화").click();
    await el.updateComplete;

    el.info = info({ status: "working" });
    await el.updateComplete;

    expect(view(el)).toBe("대화");
  });
});
