import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "./wails";

const fake = vi.hoisted(() => ({
  reopened: [] as string[],
  reopen: (() => Promise.resolve()) as () => Promise<void>,
  errors: [] as { title: string; message: string }[],
}));

vi.mock("./wails", () => ({
  onChatMessages: () => () => undefined,
  sendMessage: () => Promise.resolve(),
  reopenSession: (id: string) => {
    fake.reopened.push(id);
    return fake.reopen();
  },
  showError: (title: string, message: string) => {
    fake.errors.push({ title, message });
    return Promise.resolve();
  },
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

describe("metamong-session", () => {
  beforeEach(() => {
    fake.reopened = [];
    fake.reopen = () => Promise.resolve();
    fake.errors = [];
  });
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("starts in the terminal view", async () => {
    const el = await mount();

    expect(view(el)).toBe("터미널");
  });

  it("switches to the conversation view", async () => {
    const el = await mount();

    button(el, "대화").click();
    await el.updateComplete;

    expect(view(el)).toBe("대화");
  });

  it("switches back to the terminal when the chat asks to confirm there", async () => {
    const el = await mount(info({ status: "blocked" }));
    button(el, "대화").click();
    await el.updateComplete;

    const chat = el.shadowRoot?.querySelector("metamong-chat");
    await chat?.updateComplete;
    const confirm = [...(chat?.shadowRoot?.querySelectorAll("button") ?? [])].find((b) =>
      b.textContent?.includes("터미널"),
    );
    confirm?.click();
    await el.updateComplete;

    expect(view(el)).toBe("터미널");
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

  it("keeps the reopen button outside the closed panel", async () => {
    const el = await mount(info({ status: "exited" }));
    el.panelOpen = false;
    await el.updateComplete;

    expect(button(el, "다시 열기").closest("[hidden]")).toBeNull();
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

  it("warns about settings files found in the working directory", async () => {
    const el = await mount(info({ warnings: [".mcp.json", ".claude/settings.json"] }));

    expect(text(el)).toContain(".mcp.json");
    expect(text(el)).toContain(".claude/settings.json");
  });

  it("shows no warning when there are no settings files", async () => {
    const el = await mount();

    expect(el.shadowRoot?.querySelector('[role="alert"]')).toBeNull();
  });

  it("reopens an exited session", async () => {
    const el = await mount(info({ status: "exited" }));

    button(el, "다시 열기").click();

    expect(fake.reopened).toEqual(["s1"]);
  });

  it("offers no reopen while the agent runs", async () => {
    const el = await mount(info({ status: "working" }));

    expect(() => button(el, "다시 열기")).toThrow();
  });

  it("shows no dialog when reopening fails because the app is closing", async () => {
    let rejected!: () => void;
    const done = new Promise<void>((r) => (rejected = r));
    fake.reopen = () => {
      rejected();
      return Promise.reject(new Error("desktop controller closed", { cause: { code: "closed" } }));
    };
    const el = await mount(info({ status: "exited" }));

    button(el, "다시 열기").click();

    await done;
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.errors).toEqual([]);
  });

  it("shows an error dialog when reopening fails", async () => {
    fake.reopen = () => Promise.reject(new Error("too many running sessions"));
    const el = await mount(info({ status: "exited" }));

    button(el, "다시 열기").click();

    await vi.waitFor(() => expect(fake.errors).toHaveLength(1));
    expect(fake.errors[0].message).toContain("too many running sessions");
  });
});
