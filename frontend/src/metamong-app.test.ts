import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo, SessionStatus } from "./wails";

type Listener = (s: SessionInfo) => void;
const fake = vi.hoisted(() => ({
  list: (() => Promise.resolve([])) as () => Promise<SessionInfo[]>,
  listeners: new Set<(s: SessionInfo) => void>(),
  create: (() => Promise.resolve("")) as () => Promise<string>,
  close: (() => Promise.resolve()) as (id: string) => Promise<void>,
  closed: [] as string[],
  errors: [] as { title: string; message: string }[],
}));

vi.mock("./wails", () => ({
  listSessions: () => fake.list(),
  onSessionChanged: (cb: Listener) => {
    fake.listeners.add(cb);
    return () => fake.listeners.delete(cb);
  },
  newSession: () => fake.create(),
  closeSession: (id: string) => {
    fake.closed.push(id);
    return fake.close(id);
  },
  showError: (title: string, message: string) => {
    fake.errors.push({ title, message });
    return Promise.resolve();
  },
}));
// Each session view has its own tests; here it is an empty element.
vi.mock("./metamong-session", () => ({}));

import "./metamong-app";
import type { MetamongApp } from "./metamong-app";

function info(id: string, title = "새 세션", status: SessionStatus = "idle"): SessionInfo {
  return { session_id: id, title, status, warnings: [] };
}

function emit(s: SessionInfo) {
  fake.listeners.forEach((cb) => cb(s));
}

async function mount(): Promise<MetamongApp> {
  const el = document.createElement("metamong-app");
  document.body.append(el);
  await vi.waitFor(() => expect(el.shadowRoot?.textContent).not.toContain("Loading"));
  return el;
}

function tabs(el: MetamongApp): HTMLElement[] {
  return [...(el.shadowRoot?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
}

/** Tab labels as the user sees them, in order. */
async function tabLabels(el: MetamongApp): Promise<string[]> {
  await el.updateComplete;
  return tabs(el).map((t) => t.textContent?.trim().replace(/\s+/g, " ") ?? "");
}

async function selected(el: MetamongApp): Promise<string> {
  await el.updateComplete;
  const t = tabs(el).find((x) => x.getAttribute("aria-selected") === "true");
  return t?.dataset.session ?? "";
}

function button(root: ParentNode | null | undefined, label: string): HTMLButtonElement {
  const b = [...(root?.querySelectorAll("button") ?? [])].find(
    (x) => x.textContent?.trim() === label || x.getAttribute("aria-label") === label,
  );
  if (!b) throw new Error(`no button "${label}"`);
  return b;
}

describe("metamong-app", () => {
  beforeEach(() => {
    fake.list = () => Promise.resolve([]);
    fake.listeners.clear();
    fake.create = () => Promise.resolve("");
    fake.close = () => Promise.resolve();
    fake.closed = [];
    fake.errors = [];
  });
  afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
  });

  it("shows a new session button and no tabs when no session is open", async () => {
    const el = await mount();

    expect(tabs(el)).toEqual([]);
    expect(() => button(el.shadowRoot, "새 세션")).not.toThrow();
  });

  it("lists the sessions that were open before load", async () => {
    fake.list = () => Promise.resolve([info("a", "first"), info("b", "second")]);

    const el = await mount();

    expect(await tabLabels(el)).toEqual([
      expect.stringContaining("first"),
      expect.stringContaining("second"),
    ]);
  });

  it("opens a new session and makes its tab active", async () => {
    fake.list = () => Promise.resolve([info("a")]);
    fake.create = () => {
      emit(info("b"));
      return Promise.resolve("b");
    };
    const el = await mount();

    button(el.shadowRoot, "새 세션").click();

    await vi.waitFor(async () => expect(await selected(el)).toBe("b"));
    expect(tabs(el)).toHaveLength(2);
  });

  it("shows an error dialog when a new session fails to start", async () => {
    fake.create = () => Promise.reject(new Error("prepare agent working directory: denied"));
    const el = await mount();

    button(el.shadowRoot, "새 세션").click();

    await vi.waitFor(() => expect(fake.errors).toHaveLength(1));
    expect(fake.errors[0].message).toContain("denied");
  });

  it("shows no dialog when the app is closing", async () => {
    fake.list = () => Promise.resolve([info("a")]);
    fake.create = () =>
      Promise.reject(new Error("desktop controller closed", { cause: { code: "closed" } }));
    fake.close = () =>
      Promise.reject(new Error("desktop controller closed", { cause: { code: "closed" } }));
    const el = await mount();

    button(el.shadowRoot, "새 세션").click();
    button(tabs(el)[0], "세션 닫기").click();

    await vi.waitFor(() => expect(fake.closed).toEqual(["a"]));
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.errors).toEqual([]);
  });

  it("updates a tab's title and status in place", async () => {
    fake.list = () => Promise.resolve([info("a")]);
    const el = await mount();

    emit(info("a", "draw a sales chart", "working"));

    const [label] = await tabLabels(el);
    expect(label).toContain("draw a sales chart");
    expect(label).toContain("작업 중");
  });

  it("switches the active tab on click", async () => {
    fake.list = () => Promise.resolve([info("a"), info("b")]);
    const el = await mount();

    tabs(el)[1].click();

    expect(await selected(el)).toBe("b");
  });

  it("closes a session from its tab", async () => {
    fake.list = () => Promise.resolve([info("a")]);
    const el = await mount();

    button(tabs(el)[0], "세션 닫기").click();

    expect(fake.closed).toEqual(["a"]);
  });

  it("shows an error dialog when closing fails", async () => {
    fake.list = () => Promise.resolve([info("a")]);
    fake.close = () => Promise.reject(new Error("close timed out"));
    const el = await mount();

    button(tabs(el)[0], "세션 닫기").click();

    await vi.waitFor(() => expect(fake.errors).toHaveLength(1));
    expect(fake.errors[0].message).toContain("close timed out");
  });

  it("moves to the right tab when the active tab closes", async () => {
    fake.list = () => Promise.resolve([info("a"), info("b"), info("c")]);
    const el = await mount();
    tabs(el)[1].click();

    emit(info("b", "새 세션", "closed"));

    expect(await tabLabels(el)).toHaveLength(2);
    expect(await selected(el)).toBe("c");
  });

  it("moves to the left tab when the last active tab closes", async () => {
    fake.list = () => Promise.resolve([info("a"), info("b")]);
    const el = await mount();
    tabs(el)[1].click();

    emit(info("b", "새 세션", "closed"));

    expect(await selected(el)).toBe("a");
  });

  it("does not bring back a session that closed while the list was loading", async () => {
    let resolve: (l: SessionInfo[]) => void = () => undefined;
    fake.list = () => new Promise((r) => (resolve = r));
    const el = document.createElement("metamong-app");
    document.body.append(el);

    emit(info("a", "새 세션", "closed"));
    emit(info("b", "updated", "working"));
    resolve([info("a"), info("b", "stale")]);

    await vi.waitFor(async () => expect(await tabLabels(el)).toHaveLength(1));
    expect((await tabLabels(el))[0]).toContain("updated");
  });

  it("collapses and expands the agent panel for every session", async () => {
    fake.list = () => Promise.resolve([info("a"), info("b")]);
    const el = await mount();
    const toggle = button(el.shadowRoot, "에이전트 패널");
    const panelOpen = () =>
      [...(el.shadowRoot?.querySelectorAll("metamong-session") ?? [])].map(
        (s) => (s as HTMLElement & { panelOpen?: boolean }).panelOpen,
      );

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(panelOpen()).toEqual([true, true]);

    toggle.click();
    await el.updateComplete;

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(panelOpen()).toEqual([false, false]);

    toggle.click();
    await el.updateComplete;

    expect(panelOpen()).toEqual([true, true]);
  });

  it("remembers a collapsed agent panel the next time it opens", async () => {
    const first = await mount();
    button(first.shadowRoot, "에이전트 패널").click();
    await first.updateComplete;
    first.remove();

    const el = await mount();

    expect(button(el.shadowRoot, "에이전트 패널").getAttribute("aria-expanded")).toBe("false");
  });

  it("starts with the agent panel expanded when storage cannot be read", async () => {
    localStorage.setItem("metamong.agentPanel", "closed");
    const spy = vi.spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      const el = await mount();

      expect(button(el.shadowRoot, "에이전트 패널").getAttribute("aria-expanded")).toBe("true");
    } finally {
      spy.mockRestore();
    }
  });

  it("applies a resized panel width to every session and remembers it", async () => {
    fake.list = () => Promise.resolve([info("a"), info("b")]);
    const first = await mount();
    const sessions = (el: HTMLElement) =>
      [...(el.shadowRoot?.querySelectorAll("metamong-session") ?? [])] as (HTMLElement & {
        panelWidth?: number;
      })[];

    sessions(first)[0].dispatchEvent(new CustomEvent("panel-resize", { detail: 500 }));
    await first.updateComplete;

    expect(sessions(first).map((s) => s.panelWidth)).toEqual([500, 500]);
    first.remove();

    const el = await mount();
    expect(sessions(el).map((s) => s.panelWidth)).toEqual([500, 500]);
  });

  it("keeps the agent panel at least 280px wide", async () => {
    fake.list = () => Promise.resolve([info("a")]);
    const el = await mount();
    const session = el.shadowRoot?.querySelector("metamong-session") as HTMLElement & {
      panelWidth?: number;
    };

    session.dispatchEvent(new CustomEvent("panel-resize", { detail: 100 }));
    await el.updateComplete;

    expect(session.panelWidth).toBe(280);
  });

  it("starts with the default panel width when the stored width is not usable", async () => {
    fake.list = () => Promise.resolve([info("a")]);
    localStorage.setItem("metamong.agentPanelWidth", "abc");
    const el = await mount();
    const session = el.shadowRoot?.querySelector("metamong-session") as HTMLElement & {
      panelWidth?: number;
    };

    expect(session.panelWidth).toBe(0);
  });

  it("lists sessions in a vertical list", async () => {
    fake.list = () => Promise.resolve([info("a"), info("b")]);
    const el = await mount();

    const list = el.shadowRoot?.querySelector('[role="tablist"]');
    expect(list?.getAttribute("aria-orientation")).toBe("vertical");
  });

  it("moves to the next and previous session with the arrow keys and stops at the ends", async () => {
    fake.list = () => Promise.resolve([info("a"), info("b"), info("c")]);
    const el = await mount();
    const press = async (key: string) => {
      const current = tabs(el).find((x) => x.getAttribute("aria-selected") === "true");
      current?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, composed: true }));
      await el.updateComplete;
    };

    await press("ArrowDown");
    expect(await selected(el)).toBe("b");
    expect(el.shadowRoot?.activeElement).toBe(tabs(el)[1]);

    await press("ArrowDown");
    await press("ArrowDown");
    expect(await selected(el)).toBe("c");

    await press("ArrowUp");
    expect(await selected(el)).toBe("b");
    expect(el.shadowRoot?.activeElement).toBe(tabs(el)[1]);

    await press("ArrowUp");
    await press("ArrowUp");
    expect(await selected(el)).toBe("a");
  });

  it("collapses the session sidebar and remembers it", async () => {
    fake.list = () => Promise.resolve([info("a")]);
    const first = await mount();
    const toggle = button(first.shadowRoot, "세션 목록");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    toggle.click();
    await first.updateComplete;

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(first.shadowRoot?.querySelector('[role="tablist"]')?.closest("[hidden]")).not.toBeNull();
    first.remove();

    const el = await mount();
    expect(button(el.shadowRoot, "세션 목록").getAttribute("aria-expanded")).toBe("false");
  });

  it("starts with the session sidebar expanded when storage cannot be read", async () => {
    localStorage.setItem("metamong.sidebar", "closed");
    const spy = vi.spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      const el = await mount();

      expect(button(el.shadowRoot, "세션 목록").getAttribute("aria-expanded")).toBe("true");
    } finally {
      spy.mockRestore();
    }
  });

  it("stops listening after it is removed", async () => {
    const el = await mount();

    el.remove();

    expect(fake.listeners.size).toBe(0);
  });
});
