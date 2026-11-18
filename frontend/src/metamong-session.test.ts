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
