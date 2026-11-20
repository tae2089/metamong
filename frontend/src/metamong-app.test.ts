import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo, SessionStatus } from "./wails";

type Listener = (s: SessionInfo) => void;
const fake = vi.hoisted(() => ({
  list: (() => Promise.resolve([])) as () => Promise<SessionInfo[]>,
  listeners: new Set<(s: SessionInfo) => void>(),
  create: (() => Promise.resolve("")) as (model?: string) => Promise<string>,
  close: (() => Promise.resolve()) as (id: string) => Promise<void>,
  closed: [] as string[],
  reopen: (() => Promise.resolve()) as (id: string) => Promise<void>,
  reopened: [] as string[],
  errors: [] as { title: string; message: string }[],
  loggedIn: (() => Promise.resolve(true)) as () => Promise<boolean>,
  loginCancels: 0,
  /** Window calls in order: "drag" or "zoom". */
  window: [] as string[],
  /** Desktop notifications sent, in order. */
  alerts: [] as { title: string; body: string }[],
  alert: (() => Promise.resolve()) as () => Promise<void>,
}));

vi.mock("./wails", () => ({
  listSessions: () => fake.list(),
  onSessionChanged: (cb: Listener) => {
    fake.listeners.add(cb);
    return () => fake.listeners.delete(cb);
  },
  newSession: (model?: string) => fake.create(model),
  closeSession: (id: string) => {
    fake.closed.push(id);
    return fake.close(id);
  },
  reopenSession: (id: string) => {
    fake.reopened.push(id);
    return fake.reopen(id);
  },
  showError: (title: string, message: string) => {
    fake.errors.push({ title, message });
    return Promise.resolve();
  },
  loginStatus: () => fake.loggedIn(),
  cancelLogin: () => {
    fake.loginCancels++;
    return Promise.resolve();
  },
  startWindowDrag: () => fake.window.push("drag"),
  toggleWindowZoom: () => fake.window.push("zoom"),
  notifyDesktop: (title: string, body: string) => {
    fake.alerts.push({ title, body });
    return fake.alert();
  },
}));
// Each session view has its own tests; here it is an empty element.
vi.mock("./metamong-session", () => ({}));
// The login card has its own tests; here it is an empty element.
vi.mock("./metamong-login", () => ({}));
vi.mock("./metamong-mcp-approval", () => ({}));
vi.mock("./metamong-folder-trust", () => ({}));

import "./metamong-app";
import type { MetamongApp } from "./metamong-app";
import type { MetamongNotices } from "./metamong-notices";
import { noticeText, type Notice } from "./notices";

function textOf(n: Notice | undefined): string | undefined {
  return n && noticeText(n);
}

function info(id: string, title = "", status: SessionStatus = "idle"): SessionInfo {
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

function notices(el: MetamongApp): MetamongNotices {
  const n = el.shadowRoot?.querySelector("metamong-notices");
  if (!n) throw new Error("no notices");
  return n;
}

/** The unconfirmed notice count the bell shows. */
async function bellCount(el: MetamongApp): Promise<string> {
  await el.updateComplete;
  const n = notices(el);
  await n.updateComplete;
  return n.shadowRoot?.querySelector('button[aria-label="알림"]')?.textContent?.trim() ?? "";
}

describe("metamong-app", () => {
  beforeEach(() => {
    fake.list = () => Promise.resolve([]);
    fake.listeners.clear();
    fake.create = () => Promise.resolve("");
    fake.close = () => Promise.resolve();
    fake.closed = [];
    fake.loginCancels = 0;
    fake.reopen = () => Promise.resolve();
    fake.reopened = [];
    fake.errors = [];
    fake.window = [];
    fake.alerts = [];
    fake.alert = () => Promise.resolve();
    fake.loggedIn = () => Promise.resolve(true);
  });
  afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("sends a desktop notification for a session change while the window is in the background", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    fake.list = () => Promise.resolve([info("a", "fix build", "working"), info("b", "", "idle")]);
    await mount();

    emit(info("a", "fix build", "done"));
    emit(info("b", "", "blocked"));
    emit(info("a", "fix build", "exited"));
    emit(info("c", "", "done"));

    expect(fake.alerts).toEqual([
      { title: "fix build", body: "Claude가 응답을 마쳤습니다" },
      { title: "새 세션", body: "Claude가 답을 기다립니다" },
      { title: "fix build", body: "세션이 종료되었습니다" },
    ]);
  });

  it("sends no desktop notification while the window has focus", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    fake.list = () => Promise.resolve([info("a", "fix build", "working")]);
    await mount();

    emit(info("a", "fix build", "done"));

    expect(fake.alerts).toEqual([]);
  });

  it("says nothing when desktop notifications are unavailable and warns on other failures", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fake.alert = () =>
      Promise.reject(new Error("off", { cause: { code: "notifications_unavailable" } }));
    fake.list = () => Promise.resolve([info("a", "fix build", "working")]);
    await mount();

    emit(info("a", "fix build", "done"));
    await vi.waitFor(() => expect(fake.alerts).toHaveLength(1));
    await Promise.resolve();
    expect(warn).not.toHaveBeenCalled();

    fake.alert = () => Promise.reject(new Error("center failed"));
    emit(info("a", "fix build", "working"));
    emit(info("a", "fix build", "done"));
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
    expect(fake.errors).toEqual([]);
  });

  it("shows a new session button and no tabs when no session is open", async () => {
    const el = await mount();

    expect(tabs(el)).toEqual([]);
    expect(() => button(el.shadowRoot, "새 세션")).not.toThrow();
  });

  it("starts a session from the empty screen's labelled button", async () => {
    const create = vi.fn(() => Promise.resolve("a"));
    fake.create = create;
    const el = await mount();

    const start = [...(el.shadowRoot?.querySelectorAll("button") ?? [])].find(
      (b) => b.textContent?.trim() === "새 세션",
    );
    if (!start) throw new Error("no labelled 새 세션 button on the empty screen");
    start.click();

    expect(create).toHaveBeenCalled();
  });

  it("lists the sessions that were open before load", async () => {
    fake.list = () => Promise.resolve([info("a", "first"), info("b", "second")]);

    const el = await mount();

    expect(await tabLabels(el)).toEqual([
      expect.stringContaining("first"),
      expect.stringContaining("second"),
    ]);
  });

  it("names a session without a title as a new session", async () => {
    fake.list = () => Promise.resolve([info("a", "")]);

    const el = await mount();

    const title = tabs(el)[0]?.querySelector(".title")?.textContent?.trim();
    expect(title).toBe("새 세션");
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

  it("starts a session with the chosen model", async () => {
    const create = vi.fn(() => Promise.resolve("haiku-session"));
    fake.create = create;
    const el = await mount();
    const model = el.shadowRoot?.querySelector<HTMLSelectElement>("#new-session-model");
    if (!model) throw new Error("Missing model picker");
    model.value = "haiku";
    button(el.shadowRoot, "새 세션").click();
    expect(create).toHaveBeenCalledWith("haiku");
  });

  it("shows an error dialog when a new session fails to start", async () => {
    fake.create = () => Promise.reject(new Error("prepare agent working directory: denied"));
    const el = await mount();

    button(el.shadowRoot, "새 세션").click();

    await vi.waitFor(() => expect(fake.errors).toHaveLength(1));
    expect(fake.errors[0].message).toContain("denied");
  });

  it("shows the login card instead of the new session button without a Claude login", async () => {
    fake.loggedIn = () => Promise.resolve(false);
    const el = await mount();

    await vi.waitFor(() => expect(el.shadowRoot?.querySelector("metamong-login")).not.toBeNull());
    expect(() => button(el.shadowRoot?.querySelector(".empty"), "새 세션")).toThrow();
  });

  it("shows no login card when Claude has a login", async () => {
    const el = await mount();
    await el.updateComplete;

    expect(el.shadowRoot?.querySelector("metamong-login")).toBeNull();
  });

  it("shows no login card when the login status cannot be read", async () => {
    fake.loggedIn = () => Promise.reject(new Error("claude not found"));
    const el = await mount();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;

    expect(el.shadowRoot?.querySelector("metamong-login")).toBeNull();
    expect(() => button(el.shadowRoot, "새 세션")).not.toThrow();
  });

  it("shows the login card instead of a dialog when a session needs a login", async () => {
    fake.create = () =>
      Promise.reject(new Error("claude login required", { cause: { code: "login_required" } }));
    const el = await mount();

    button(el.shadowRoot, "새 세션").click();

    await vi.waitFor(() => expect(el.shadowRoot?.querySelector("metamong-login")).not.toBeNull());
    expect(fake.errors).toEqual([]);
  });

  it("shows the login card instead of a dialog when a reopen needs a login", async () => {
    fake.list = () => Promise.resolve([info("a", "first", "exited")]);
    fake.reopen = () =>
      Promise.reject(new Error("claude login required", { cause: { code: "login_required" } }));
    const el = await mount();

    button(tabs(el)[0], "세션 다시 열기").click();

    await vi.waitFor(() => expect(el.shadowRoot?.querySelector("metamong-login")).not.toBeNull());
    expect(fake.errors).toEqual([]);
  });

  it("leaves open sessions visible at start without a Claude login", async () => {
    fake.loggedIn = () => Promise.resolve(false);
    fake.list = () => Promise.resolve([info("a", "first", "exited")]);
    const el = await mount();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;

    expect(el.shadowRoot?.querySelector("metamong-login")).toBeNull();
  });

  it("lets the user close the login card over open sessions", async () => {
    fake.list = () => Promise.resolve([info("a", "first", "exited")]);
    fake.reopen = () =>
      Promise.reject(new Error("claude login required", { cause: { code: "login_required" } }));
    const el = await mount();
    button(tabs(el)[0], "세션 다시 열기").click();
    await vi.waitFor(() => expect(el.shadowRoot?.querySelector("metamong-login")).not.toBeNull());

    button(el.shadowRoot, "로그인 닫기").click();
    await el.updateComplete;

    expect(el.shadowRoot?.querySelector("metamong-login")).toBeNull();
  });

  it("ends a running login when the user closes the login card", async () => {
    fake.list = () => Promise.resolve([info("a", "first", "exited")]);
    fake.reopen = () =>
      Promise.reject(new Error("claude login required", { cause: { code: "login_required" } }));
    const el = await mount();
    button(tabs(el)[0], "세션 다시 열기").click();
    await vi.waitFor(() => expect(el.shadowRoot?.querySelector("metamong-login")).not.toBeNull());

    button(el.shadowRoot, "로그인 닫기").click();

    expect(fake.loginCancels).toBe(1);
  });

  it("closes the login card when the login is done", async () => {
    fake.loggedIn = () => Promise.resolve(false);
    const el = await mount();
    const card = await vi.waitFor(() => {
      const c = el.shadowRoot?.querySelector("metamong-login");
      if (!c) throw new Error("no login card");
      return c;
    });

    card.dispatchEvent(new CustomEvent("login-done"));
    await el.updateComplete;

    expect(el.shadowRoot?.querySelector("metamong-login")).toBeNull();
    expect(() => button(el.shadowRoot, "새 세션")).not.toThrow();
  });

  it("shows the MCP approval card instead of a dialog when a server needs a decision", async () => {
    fake.create = () =>
      Promise.reject(
        new Error("approve MCP servers", { cause: { code: "mcp_approval_required" } }),
      );
    const el = await mount();

    button(el.shadowRoot, "새 세션").click();

    await vi.waitFor(() =>
      expect(el.shadowRoot?.querySelector("metamong-mcp-approval")).not.toBeNull(),
    );
    expect(fake.errors).toEqual([]);
  });

  it("shows the MCP approval card when a reopen needs a decision", async () => {
    fake.list = () => Promise.resolve([info("a", "first", "exited")]);
    fake.reopen = () =>
      Promise.reject(
        new Error("approve MCP servers", { cause: { code: "mcp_approval_required" } }),
      );
    const el = await mount();

    button(tabs(el)[0], "세션 다시 열기").click();

    await vi.waitFor(() =>
      expect(el.shadowRoot?.querySelector("metamong-mcp-approval")).not.toBeNull(),
    );
    expect(fake.errors).toEqual([]);
  });

  it("closes the MCP approval card when the user closes it or every server is decided", async () => {
    fake.create = () =>
      Promise.reject(
        new Error("approve MCP servers", { cause: { code: "mcp_approval_required" } }),
      );
    const el = await mount();
    button(el.shadowRoot, "새 세션").click();
    const card = await vi.waitFor(() => {
      const c = el.shadowRoot?.querySelector("metamong-mcp-approval");
      if (!c) throw new Error("no MCP approval card");
      return c;
    });

    card.dispatchEvent(new CustomEvent("mcp-approval-done"));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("metamong-mcp-approval")).toBeNull();

    button(el.shadowRoot, "새 세션").click();
    await vi.waitFor(() =>
      expect(el.shadowRoot?.querySelector("metamong-mcp-approval")).not.toBeNull(),
    );
    button(el.shadowRoot, "MCP 승인 닫기").click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("metamong-mcp-approval")).toBeNull();
  });

  it("shows only the login card when a login and an MCP decision are both needed", async () => {
    fake.list = () => Promise.resolve([info("a")]);
    const codes = ["login_required", "mcp_approval_required"];
    fake.create = () =>
      Promise.reject(new Error("start refused", { cause: { code: codes.shift() } }));
    const el = await mount();

    button(el.shadowRoot, "새 세션").click();
    await vi.waitFor(() => expect(el.shadowRoot?.querySelector("metamong-login")).not.toBeNull());
    button(el.shadowRoot, "새 세션").click();
    await vi.waitFor(() => expect(codes).toEqual([]));
    await el.updateComplete;

    expect(el.shadowRoot?.querySelector("metamong-login")).not.toBeNull();
    expect(el.shadowRoot?.querySelector("metamong-mcp-approval")).toBeNull();
  });

  it("shows the folder trust card instead of a dialog when the work folder is not trusted", async () => {
    fake.create = () =>
      Promise.reject(new Error("trust the folder", { cause: { code: "folder_trust_required" } }));
    const el = await mount();

    button(el.shadowRoot, "새 세션").click();

    await vi.waitFor(() =>
      expect(el.shadowRoot?.querySelector("metamong-folder-trust")).not.toBeNull(),
    );
    expect(fake.errors).toEqual([]);
  });

  it("shows the folder trust card when a reopen needs trust", async () => {
    fake.list = () => Promise.resolve([info("a", "first", "exited")]);
    fake.reopen = () =>
      Promise.reject(new Error("trust the folder", { cause: { code: "folder_trust_required" } }));
    const el = await mount();

    button(tabs(el)[0], "세션 다시 열기").click();

    await vi.waitFor(() =>
      expect(el.shadowRoot?.querySelector("metamong-folder-trust")).not.toBeNull(),
    );
    expect(fake.errors).toEqual([]);
  });

  it("closes the folder trust card when the user closes it or trusts the folder", async () => {
    fake.create = () =>
      Promise.reject(new Error("trust the folder", { cause: { code: "folder_trust_required" } }));
    const el = await mount();
    button(el.shadowRoot, "새 세션").click();
    const card = await vi.waitFor(() => {
      const c = el.shadowRoot?.querySelector("metamong-folder-trust");
      if (!c) throw new Error("no folder trust card");
      return c;
    });

    card.dispatchEvent(new CustomEvent("folder-trust-done"));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("metamong-folder-trust")).toBeNull();

    button(el.shadowRoot, "새 세션").click();
    await vi.waitFor(() =>
      expect(el.shadowRoot?.querySelector("metamong-folder-trust")).not.toBeNull(),
    );
    button(el.shadowRoot, "폴더 신뢰 닫기").click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("metamong-folder-trust")).toBeNull();
  });

  it("shows only the folder trust card when trust and an MCP decision are both needed", async () => {
    fake.list = () => Promise.resolve([info("a")]);
    const codes = ["folder_trust_required", "mcp_approval_required"];
    fake.create = () =>
      Promise.reject(new Error("start refused", { cause: { code: codes.shift() } }));
    const el = await mount();

    button(el.shadowRoot, "새 세션").click();
    await vi.waitFor(() =>
      expect(el.shadowRoot?.querySelector("metamong-folder-trust")).not.toBeNull(),
    );
    button(el.shadowRoot, "새 세션").click();
    await vi.waitFor(() => expect(codes).toEqual([]));
    await el.updateComplete;

    expect(el.shadowRoot?.querySelector("metamong-folder-trust")).not.toBeNull();
    expect(el.shadowRoot?.querySelector("metamong-mcp-approval")).toBeNull();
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

  it("forgets the canvas layout of a closed session", async () => {
    localStorage.setItem("metamong.canvasLayout.a", '{"c":{"x":0,"y":0,"w":6,"h":4}}');
    localStorage.setItem("metamong.canvasLayout.b", '{"c":{"x":0,"y":0,"w":6,"h":4}}');
    fake.list = () => Promise.resolve([info("a"), info("b")]);
    const el = await mount();

    button(tabs(el)[0], "세션 닫기").click();

    await vi.waitFor(() => expect(localStorage.getItem("metamong.canvasLayout.a")).toBeNull());
    expect(localStorage.getItem("metamong.canvasLayout.b")).not.toBeNull();
  });

  it("keeps the canvas layout when closing fails", async () => {
    localStorage.setItem("metamong.canvasLayout.a", '{"c":{"x":0,"y":0,"w":6,"h":4}}');
    fake.list = () => Promise.resolve([info("a")]);
    fake.close = () => Promise.reject(new Error("close timed out"));
    const el = await mount();

    button(tabs(el)[0], "세션 닫기").click();

    await vi.waitFor(() => expect(fake.errors).toHaveLength(1));
    expect(localStorage.getItem("metamong.canvasLayout.a")).not.toBeNull();
  });

  it("shows an error dialog when closing fails", async () => {
    fake.list = () => Promise.resolve([info("a")]);
    fake.close = () => Promise.reject(new Error("close timed out"));
    const el = await mount();

    button(tabs(el)[0], "세션 닫기").click();

    await vi.waitFor(() => expect(fake.errors).toHaveLength(1));
    expect(fake.errors[0].message).toContain("close timed out");
  });

  it("reopens an exited session from its row without selecting it", async () => {
    fake.list = () => Promise.resolve([info("a"), info("b", "", "exited")]);
    const el = await mount();

    button(tabs(el)[1], "세션 다시 열기").click();

    expect(fake.reopened).toEqual(["b"]);
    expect(await selected(el)).toBe("a");
  });

  it("reopens a session when its view asks", async () => {
    fake.list = () => Promise.resolve([info("a", "", "exited")]);
    const el = await mount();

    el.shadowRoot?.querySelector("metamong-session")?.dispatchEvent(new CustomEvent("reopen"));

    expect(fake.reopened).toEqual(["a"]);
  });

  it("tells the view whether its reopen worked", async () => {
    fake.list = () => Promise.resolve([info("a", "", "exited")]);
    fake.reopen = () => Promise.reject(new Error("too many sessions"));
    const el = await mount();
    const results: boolean[] = [];

    el.shadowRoot
      ?.querySelector("metamong-session")
      ?.dispatchEvent(
        new CustomEvent("reopen", { detail: { settled: (ok: boolean) => results.push(ok) } }),
      );

    await vi.waitFor(() => expect(results).toEqual([false]));
  });

  it("asks to reopen only once while a reopen is in flight", async () => {
    fake.list = () => Promise.resolve([info("a", "", "exited")]);
    let finish = () => {};
    fake.reopen = () => new Promise<void>((r) => (finish = r));
    const el = await mount();

    button(tabs(el)[0], "세션 다시 열기").click();
    button(tabs(el)[0], "세션 다시 열기").click();
    finish();
    // The second press counts once the first reopen has finished.
    await vi.waitFor(() => {
      button(tabs(el)[0], "세션 다시 열기").click();
      expect(fake.reopened).toEqual(["a", "a"]);
    });
  });

  it("offers no reopen on a row whose agent runs", async () => {
    fake.list = () => Promise.resolve([info("a", "", "working")]);
    const el = await mount();

    expect(() => button(tabs(el)[0], "세션 다시 열기")).toThrow();
  });

  it("shows an error dialog when reopening fails", async () => {
    fake.list = () => Promise.resolve([info("a", "", "exited")]);
    fake.reopen = () => Promise.reject(new Error("too many running sessions"));
    const el = await mount();

    button(tabs(el)[0], "세션 다시 열기").click();

    await vi.waitFor(() => expect(fake.errors).toHaveLength(1));
    expect(fake.errors[0].message).toContain("too many running sessions");
  });

  it("shows no dialog when reopening fails because the app is closing", async () => {
    fake.list = () => Promise.resolve([info("a", "", "exited")]);
    const failed = Promise.reject(
      new Error("desktop controller closed", { cause: { code: "closed" } }),
    );
    failed.catch(() => undefined);
    fake.reopen = () => failed;
    const el = await mount();

    button(tabs(el)[0], "세션 다시 열기").click();

    // The app handles the rejection before this test's own handler runs.
    await failed.catch(() => undefined);
    expect(fake.reopened).toEqual(["a"]);
    expect(fake.errors).toEqual([]);
  });

  it("tells nothing when a reopen fails to start the agent", async () => {
    fake.list = () => Promise.resolve([info("a", "first", "exited")]);
    fake.reopen = () => {
      emit({ ...info("a", "first", "idle"), warnings: [".mcp.json"] });
      emit(info("a", "first", "exited"));
      return Promise.reject(new Error("start agent: denied"));
    };
    const el = await mount();

    button(tabs(el)[0], "세션 다시 열기").click();

    await vi.waitFor(() => expect(fake.errors).toHaveLength(1));
    expect(await bellCount(el)).toBe("");
  });

  it("tells about settings files of a reopened session once it starts", async () => {
    fake.list = () => Promise.resolve([info("a", "first", "exited")]);
    let finish = () => {};
    fake.reopen = () => {
      emit({ ...info("a", "first", "idle"), warnings: [".mcp.json"] });
      return new Promise<void>((r) => (finish = r));
    };
    const el = await mount();

    button(tabs(el)[0], "세션 다시 열기").click();
    expect(await bellCount(el)).toBe("");
    finish();

    await vi.waitFor(async () => expect(await bellCount(el)).toBe("1"));
    expect(notices(el).notices[0]?.lines).toEqual([".mcp.json"]);
  });

  it("tells when a reopened agent exits before the reopen returns", async () => {
    fake.list = () => Promise.resolve([info("a", "first", "exited")]);
    fake.reopen = () => {
      emit(info("a", "first", "idle"));
      emit(info("a", "first", "exited"));
      return Promise.resolve();
    };
    const el = await mount();

    button(tabs(el)[0], "세션 다시 열기").click();

    await vi.waitFor(async () => expect(await bellCount(el)).toBe("1"));
    expect(textOf(notices(el).notices[0])).toBe("세션이 종료되었습니다");
  });

  it("tells both settings files and the exit when a reopened agent exits before the reopen returns", async () => {
    fake.list = () => Promise.resolve([info("a", "first", "exited")]);
    fake.reopen = () => {
      emit({ ...info("a", "first", "idle"), warnings: [".mcp.json"] });
      emit(info("a", "first", "exited"));
      return Promise.resolve();
    };
    const el = await mount();

    button(tabs(el)[0], "세션 다시 열기").click();

    await vi.waitFor(async () => expect(await bellCount(el)).toBe("2"));
    expect(notices(el).notices.map((n) => n.lines)).toContainEqual([".mcp.json"]);
    expect(notices(el).notices.map(noticeText)).toContain("세션이 종료되었습니다");
  });

  it("tells nothing when a reopened agent starts without settings files", async () => {
    fake.list = () => Promise.resolve([info("a", "first", "exited")]);
    const done = Promise.resolve();
    fake.reopen = () => {
      emit(info("a", "first", "idle"));
      return done;
    };
    const el = await mount();

    button(tabs(el)[0], "세션 다시 열기").click();
    await done;

    expect(await bellCount(el)).toBe("");
  });

  it("tells only settings files when the reopen returns before its change arrives", async () => {
    fake.list = () => Promise.resolve([info("a", "first", "exited")]);
    const done = Promise.resolve();
    fake.reopen = () => done;
    const el = await mount();

    button(tabs(el)[0], "세션 다시 열기").click();
    // The app sees the reply before this test resumes.
    await done;
    emit({ ...info("a", "first", "idle"), warnings: [".mcp.json"] });

    expect(await bellCount(el)).toBe("1");
    expect(notices(el).notices[0]?.lines).toEqual([".mcp.json"]);
  });

  it("tells nothing when a failed reopen returns before its changes arrive", async () => {
    fake.list = () => Promise.resolve([info("a", "first", "exited")]);
    fake.reopen = () => Promise.reject(new Error("start agent: denied"));
    const el = await mount();

    button(tabs(el)[0], "세션 다시 열기").click();
    await vi.waitFor(() => expect(fake.errors).toHaveLength(1));
    emit({ ...info("a", "first", "idle"), warnings: [".mcp.json"] });
    emit(info("a", "first", "exited"));

    expect(await bellCount(el)).toBe("");
  });

  it("tells again once the agent of a failed reopen is exited", async () => {
    fake.list = () => Promise.resolve([info("a", "first", "exited")]);
    fake.reopen = () => Promise.reject(new Error("start agent: denied"));
    const el = await mount();

    button(tabs(el)[0], "세션 다시 열기").click();
    await vi.waitFor(() => expect(fake.errors).toHaveLength(1));
    emit({ ...info("a", "first", "idle"), warnings: [".mcp.json"] });
    emit(info("a", "first", "exited"));
    emit(info("a", "first", "working"));
    emit(info("a", "first", "exited"));

    expect(await bellCount(el)).toBe("1");
    expect(textOf(notices(el).notices[0])).toBe("세션이 종료되었습니다");
  });

  it("tells with a notice when a running session exits", async () => {
    fake.list = () => Promise.resolve([info("a", "first", "working")]);
    const el = await mount();

    emit(info("a", "first", "exited"));

    expect(await bellCount(el)).toBe("1");
    expect(notices(el).notices[0]).toMatchObject({ sessionId: "a", sessionTitle: "first" });
  });

  it("tells about settings files of a new session", async () => {
    const el = await mount();

    emit({ ...info("a"), warnings: [".mcp.json"] });

    expect(await bellCount(el)).toBe("1");
    expect(notices(el).notices[0]?.lines).toEqual([".mcp.json"]);
  });

  it("does not tell about sessions restored at startup", async () => {
    fake.list = () => Promise.resolve([info("a", "first", "exited")]);
    const el = await mount();

    expect(await bellCount(el)).toBe("");
  });

  it("judges a change during the load against the listed session", async () => {
    let resolve: (l: SessionInfo[]) => void = () => undefined;
    fake.list = () => new Promise((r) => (resolve = r));
    const el = document.createElement("metamong-app");
    document.body.append(el);

    // "a" was restored running with a settings file; "b" exits during the load.
    emit({ ...info("a", "first", "working"), warnings: [".mcp.json"] });
    emit(info("b", "second", "exited"));
    resolve([
      { ...info("a", "first", "idle"), warnings: [".mcp.json"] },
      info("b", "second", "working"),
    ]);

    await vi.waitFor(async () => expect(await tabLabels(el)).toHaveLength(2));
    expect(await bellCount(el)).toBe("1");
    expect(notices(el).notices[0]?.sessionId).toBe("b");
    expect(textOf(notices(el).notices[0])).toBe("세션이 종료되었습니다");
  });

  it("tells about a session that a change during the load brings and the list lacks", async () => {
    let resolve: (l: SessionInfo[]) => void = () => undefined;
    fake.list = () => new Promise((r) => (resolve = r));
    const el = document.createElement("metamong-app");
    document.body.append(el);

    emit({ ...info("a"), warnings: [".mcp.json"] });
    resolve([]);

    await vi.waitFor(async () => expect(await tabLabels(el)).toHaveLength(1));
    expect(await bellCount(el)).toBe("1");
  });

  it("does not tell about changes during a load that fails", async () => {
    let reject: (e: Error) => void = () => undefined;
    fake.list = () => new Promise((_, r) => (reject = r));
    const el = document.createElement("metamong-app");
    document.body.append(el);

    emit(info("a", "first", "exited"));
    reject(new Error("list failed"));

    await vi.waitFor(() => expect(el.shadowRoot?.textContent).toContain("list failed"));
    expect(await bellCount(el)).toBe("");
  });

  it("remembers notices not yet confirmed the next time it opens", async () => {
    fake.list = () => Promise.resolve([info("a", "first", "working")]);
    const first = await mount();
    emit(info("a", "first", "exited"));
    await first.updateComplete;
    first.remove();

    const el = await mount();

    expect(await bellCount(el)).toBe("1");
  });

  it("forgets a confirmed notice, also the next time it opens", async () => {
    fake.list = () => Promise.resolve([info("a", "first", "working")]);
    const first = await mount();
    emit(info("a", "first", "exited"));
    await first.updateComplete;
    const id = notices(first).notices[0]?.id;

    notices(first).dispatchEvent(new CustomEvent("notice-confirm", { detail: id }));
    expect(await bellCount(first)).toBe("");
    first.remove();

    expect(await bellCount(await mount())).toBe("");
  });

  it("forgets every notice on confirm all", async () => {
    fake.list = () =>
      Promise.resolve([info("a", "first", "working"), info("b", "second", "working")]);
    const el = await mount();
    emit(info("a", "first", "exited"));
    emit(info("b", "second", "exited"));

    notices(el).dispatchEvent(new CustomEvent("notice-confirm-all"));

    expect(await bellCount(el)).toBe("");
  });

  it("selects the session a notice asks to go to", async () => {
    fake.list = () => Promise.resolve([info("a"), info("b")]);
    const el = await mount();

    notices(el).dispatchEvent(new CustomEvent("notice-open", { detail: "b" }));

    expect(await selected(el)).toBe("b");
  });

  it("offers a notice's way only to sessions in the list", async () => {
    fake.list = () => Promise.resolve([info("a"), info("b", "새 세션", "working")]);
    const el = await mount();

    emit(info("a", "", "exited"));
    emit(info("b", "", "exited"));
    emit(info("b", "새 세션", "closed"));
    await el.updateComplete;
    const n = notices(el);
    button(n.shadowRoot, "알림").click();
    await n.updateComplete;

    const ways = [...(n.shadowRoot?.querySelectorAll(".item") ?? [])].map((item) =>
      [...item.querySelectorAll("button")].some((b) => b.textContent?.trim() === "세션으로 이동"),
    );
    // Newest first: b's notice, then a's.
    expect(ways).toEqual([false, true]);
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

    emit(info("a", "", "closed"));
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

  const sidebarShown = (el: Element) =>
    !el.shadowRoot?.querySelector<HTMLElement>('nav[aria-label="세션 목록"]')?.hidden;

  /** Presses a key with Cmd held, from wherever focus is in the page. */
  async function cmd(el: MetamongApp, code: string, key: string, from: Element = document.body) {
    from.dispatchEvent(
      new KeyboardEvent("keydown", { code, key, metaKey: true, bubbles: true, composed: true }),
    );
    await el.updateComplete;
  }

  it("collapses the session sidebar with Cmd+B and remembers it", async () => {
    fake.list = () => Promise.resolve([info("a")]);
    const first = await mount();
    expect(sidebarShown(first)).toBe(true);

    await cmd(first, "KeyB", "b");
    expect(sidebarShown(first)).toBe(false);
    expect(first.shadowRoot?.querySelector("metamong-session")).not.toBeNull();
    first.remove();

    const el = await mount();
    expect(sidebarShown(el)).toBe(false);
    await cmd(el, "KeyB", "b");
    expect(sidebarShown(el)).toBe(true);
  });

  it("toggles the sidebar with Cmd+B while typing Korean in a text box", async () => {
    const el = await mount();
    const input = document.createElement("textarea");
    document.body.append(input);
    try {
      await cmd(el, "KeyB", "ㅠ", input);
      expect(sidebarShown(el)).toBe(false);
    } finally {
      input.remove();
    }
  });

  it("ignores B without Cmd", async () => {
    const el = await mount();
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { code: "KeyB", key: "b", bubbles: true }),
    );
    await el.updateComplete;
    expect(sidebarShown(el)).toBe(true);
  });

  it("collapses and expands the agent panel with Cmd+L, even from a text box", async () => {
    const el = await mount();
    const toggle = button(el.shadowRoot, "에이전트 패널");
    const input = document.createElement("textarea");
    document.body.append(input);
    try {
      await cmd(el, "KeyL", "ㅣ", input);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(sidebarShown(el)).toBe(true);
      await cmd(el, "KeyL", "l");
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
    } finally {
      input.remove();
    }
  });

  it.each(["KeyB", "KeyL"])("ignores %s with Ctrl, Shift or Alt", async (code) => {
    const el = await mount();
    for (const mods of [
      { ctrlKey: true },
      { metaKey: true, shiftKey: true },
      { metaKey: true, altKey: true },
    ]) {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true, ...mods }));
    }
    await el.updateComplete;
    expect(sidebarShown(el)).toBe(true);
    expect(button(el.shadowRoot, "에이전트 패널").getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps Cmd+B from reaching the focused element", async () => {
    await mount();
    const input = document.createElement("textarea");
    document.body.append(input);
    const reached = vi.fn();
    input.addEventListener("keydown", reached);
    try {
      const ev = new KeyboardEvent("keydown", {
        code: "KeyB",
        key: "b",
        metaKey: true,
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      input.dispatchEvent(ev);
      expect(reached).not.toHaveBeenCalled();
      expect(ev.defaultPrevented).toBe(true);
    } finally {
      input.remove();
    }
  });

  it("stops toggling the sidebar after it is removed", async () => {
    const el = await mount();
    el.remove();
    await cmd(el, "KeyB", "b");
    expect(sidebarShown(el)).toBe(true);
  });

  function titlebar(el: MetamongApp): Element {
    const bar = el.shadowRoot?.querySelector(".titlebar");
    if (!bar) throw new Error("no title bar");
    return bar;
  }

  function mouse(target: Element, type: string, detail = 1) {
    target.dispatchEvent(
      new MouseEvent(type, { button: 0, buttons: 1, detail, bubbles: true, composed: true }),
    );
  }

  it("drags the window when the title bar is pressed and moved", async () => {
    const el = await mount();
    const bar = titlebar(el);

    mouse(bar, "mousedown");
    expect(fake.window).toEqual([]);
    mouse(bar, "mousemove");
    mouse(bar, "mousemove");
    mouse(bar, "mouseup");
    mouse(bar, "mousemove");

    expect(fake.window).toEqual(["drag"]);
  });

  it("does not drag the window from the title bar's panel button", async () => {
    const el = await mount();
    const toggle = button(el.shadowRoot, "에이전트 패널");

    mouse(toggle, "mousedown");
    mouse(toggle, "mousemove");
    toggle.click();
    await el.updateComplete;

    expect(fake.window).toEqual([]);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("does not drag on a move without the button held or after a double press", async () => {
    const el = await mount();
    const bar = titlebar(el);

    mouse(bar, "mousedown");
    bar.dispatchEvent(new MouseEvent("mousemove", { buttons: 0, bubbles: true, composed: true }));
    mouse(bar, "mousedown", 2);
    mouse(bar, "mousemove");

    expect(fake.window).toEqual([]);
  });

  it("does not drag from the icon inside the panel button", async () => {
    const el = await mount();
    const icon = button(el.shadowRoot, "에이전트 패널").querySelector("svg");
    if (!icon) throw new Error("no icon");

    mouse(icon, "mousedown");
    mouse(icon, "mousemove");

    expect(fake.window).toEqual([]);
  });

  it("zooms the window on a title bar double click", async () => {
    const el = await mount();
    const bar = titlebar(el);

    mouse(bar, "dblclick", 2);

    expect(fake.window).toEqual(["zoom"]);
  });

  it("starts with the session sidebar expanded when storage cannot be read", async () => {
    localStorage.setItem("metamong.sidebar", "closed");
    const spy = vi.spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      const el = await mount();

      expect(sidebarShown(el)).toBe(true);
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
