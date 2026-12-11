import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "../lib/wails";

let sessionListener: ((s: SessionInfo) => void) | undefined;
const listSessions = vi.fn<() => Promise<SessionInfo[]>>();
const newSession = vi.fn(async () => "s-new");
const reopenSession = vi.fn(async () => {});
const closeSession = vi.fn(async () => {});

vi.mock("../lib/wails", () => ({
  listSessions: () => listSessions(),
  newSession: () => newSession(),
  reopenSession: (...args: unknown[]) => reopenSession(...(args as [])),
  closeSession: (...args: unknown[]) => closeSession(...(args as [])),
  notifyDesktop: vi.fn(async () => {}),
  showError: vi.fn(async () => {}),
  startWindowDrag: vi.fn(),
  toggleWindowZoom: vi.fn(),
  onSessionChanged: (cb: (s: SessionInfo) => void) => {
    sessionListener = cb;
    return () => {
      sessionListener = undefined;
    };
  },
  listMessages: vi.fn(async () => []),
  listPermissions: vi.fn(async () => []),
  listAvailableModels: vi.fn(async () => []),
  listCommandCatalog: vi.fn(async () => []),
  listSurfaces: vi.fn(async () => []),
  restoreCanvasSnapshot: vi.fn(async (_sid: string, items: unknown[]) => items),
  onChatMessages: vi.fn(() => () => {}),
  onPermissionsChanged: vi.fn(() => () => {}),
  onSurfaceChanged: vi.fn(() => () => {}),
  onInputClosed: vi.fn(() => () => {}),
  onFormRejected: vi.fn(() => () => {}),
  getSettings: vi.fn(async () => ({
    settings: {
      locale: "",
      work_dir: "",
      notify_finished: true,
      notify_waiting: true,
      notify_ended: true,
      default_provider: "",
      default_model: "",
      default_thinking: "",
      default_permission_mode: "auto",
      enabled_models: [],
    },
    providers: [],
    runtime: {
      pi_available: true,
      pi_path: "/usr/local/bin/pi",
      pi_version: "1.7.0",
      work_dir: "",
    },
  })),
  listPiModels: vi.fn(async () => []),
  updateSettings: vi.fn(async (next: unknown) => ({
    settings: next,
    providers: [],
    runtime: {
      pi_available: true,
      pi_path: "/usr/local/bin/pi",
      pi_version: "1.7.0",
      work_dir: "",
    },
  })),
  setProviderAPIKey: vi.fn(async () => ({
    settings: {},
    providers: [],
    runtime: { pi_available: true, pi_path: "", pi_version: "", work_dir: "" },
  })),
  deleteProviderAPIKey: vi.fn(async () => ({
    settings: {},
    providers: [],
    runtime: { pi_available: true, pi_path: "", pi_version: "", work_dir: "" },
  })),
}));

const { MetamongApp } = await import("./metamong-app");

describe("metamong-app", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    listSessions.mockResolvedValue([]);
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("shows welcome screen when no sessions exist and starts a new Pi session", async () => {
    const el = new MetamongApp();
    document.body.append(el);
    await el.updateComplete;
    await Promise.resolve();
    await el.updateComplete;

    const startBtn = el.shadowRoot?.querySelector(".start-btn") as HTMLButtonElement;
    expect(startBtn).not.toBeNull();
    startBtn.click();
    await Promise.resolve();
    expect(newSession).toHaveBeenCalledTimes(1);

    sessionListener?.({
      session_id: "s-new",
      title: "New Pi Session",
      status: "exited",
      warnings: [],
    });
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("metamong-session")).not.toBeNull();
    expect(el.shadowRoot?.textContent).not.toContain("function closeIcon");
    expect(el.shadowRoot?.querySelectorAll(".row-btn svg").length).toBe(1);
  });

  it("mounts one dedicated metamong-session (and canvas) per session and toggles visibility", async () => {
    listSessions.mockResolvedValue([
      { session_id: "s1", title: "First", status: "idle", warnings: [] },
      { session_id: "s2", title: "Second", status: "idle", warnings: [] },
    ]);
    const el = new MetamongApp();
    document.body.append(el);
    await el.updateComplete;
    await Promise.resolve();
    await el.updateComplete;

    const views = el.shadowRoot?.querySelectorAll("metamong-session") ?? [];
    expect(views.length).toBe(2);
    expect(views[0].hasAttribute("hidden")).toBe(false);
    expect(views[1].hasAttribute("hidden")).toBe(true);

    const tabs = el.shadowRoot?.querySelectorAll(".session-item") ?? [];
    (tabs[1] as HTMLElement).click();
    await el.updateComplete;

    expect(views[0].hasAttribute("hidden")).toBe(true);
    expect(views[1].hasAttribute("hidden")).toBe(false);
  });

  it("toggles left and right sidebars from fixed titlebar buttons without removing or moving controls", async () => {
    localStorage.clear();
    listSessions.mockResolvedValue([
      { session_id: "s1", title: "First", status: "idle", warnings: [] },
    ]);
    const el = new MetamongApp();
    document.body.append(el);
    await el.updateComplete;
    await Promise.resolve();
    await el.updateComplete;

    const leftBtn = el.shadowRoot?.querySelector(
      ".titlebar-left .sidebar-toggle-left",
    ) as HTMLButtonElement | null;
    const rightBtn = el.shadowRoot?.querySelector(
      ".titlebar-right .sidebar-toggle-right",
    ) as HTMLButtonElement | null;
    expect(leftBtn).not.toBeNull();
    expect(rightBtn).not.toBeNull();
    expect(leftBtn?.getAttribute("aria-pressed")).toBe("true");
    expect(rightBtn?.getAttribute("aria-pressed")).toBe("true");
    expect(el.shadowRoot?.querySelector(".sidebar")).not.toBeNull();

    // Collapse left sidebar
    leftBtn?.click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".sidebar")).toBeNull();
    expect(el.shadowRoot?.querySelector(".body")?.classList.contains("sidebar-closed")).toBe(true);
    expect(leftBtn?.getAttribute("aria-pressed")).toBe("false");
    expect(el.shadowRoot?.querySelector(".titlebar-left .sidebar-toggle-left")).toBe(leftBtn);

    // Re-open left sidebar
    leftBtn?.click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".sidebar")).not.toBeNull();
    expect(leftBtn?.getAttribute("aria-pressed")).toBe("true");

    // Collapse right/chat panel
    const sessionEl = el.shadowRoot?.querySelector("metamong-session") as
      (HTMLElement & { panelOpen: boolean }) | null;
    expect(sessionEl?.panelOpen).toBe(true);
    rightBtn?.click();
    await el.updateComplete;
    expect(sessionEl?.panelOpen).toBe(false);
    expect(rightBtn?.getAttribute("aria-pressed")).toBe("false");
    expect(el.shadowRoot?.querySelector(".titlebar-right .sidebar-toggle-right")).toBe(rightBtn);
  });

  it("opens visible Canvas API settings form and closes it on close button click", async () => {
    const el = new MetamongApp();
    document.body.append(el);
    await el.updateComplete;

    const apiBtn = el.shadowRoot?.querySelector(
      '.titlebar-right button[aria-label="캔버스 API"]',
    ) as HTMLButtonElement | null;
    expect(apiBtn).not.toBeNull();

    apiBtn?.click();
    await el.updateComplete;

    const settings = el.shadowRoot?.querySelector("metamong-api-settings") as HTMLElement | null;
    expect(settings).not.toBeNull();
    // Should render a visible panel (not a closed <dialog>)
    const closedDialog = settings?.shadowRoot?.querySelector("dialog:not([open])");
    expect(closedDialog).toBeNull();
    expect(settings?.shadowRoot?.querySelector('input[name="name"]')).not.toBeNull();

    const closeBtn = settings?.shadowRoot?.querySelector(".close-btn") as HTMLButtonElement | null;
    expect(closeBtn).not.toBeNull();
    closeBtn?.click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("metamong-api-settings")).toBeNull();
  });

  it("renders notifications bell directly in the titlebar and opens its dropdown", async () => {
    const el = new MetamongApp();
    document.body.append(el);
    await el.updateComplete;

    const notices = el.shadowRoot?.querySelector(".titlebar-right metamong-notices") as
      (HTMLElement & { updateComplete: Promise<boolean> }) | null;
    expect(notices).not.toBeNull();

    const bellBtn = notices?.shadowRoot?.querySelector("button.bell") as HTMLButtonElement | null;
    expect(bellBtn).not.toBeNull();

    bellBtn?.click();
    await notices?.updateComplete;
    expect(notices?.shadowRoot?.querySelector(".list[role='dialog']")).not.toBeNull();
  });

  it("opens and closes Settings modal with Cmd+, and Escape", async () => {
    const el = new MetamongApp();
    document.body.append(el);
    await el.updateComplete;

    expect(el.shadowRoot?.querySelector("metamong-settings")).toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: ",", metaKey: true }));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("metamong-settings")).not.toBeNull();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("metamong-settings")).toBeNull();
  });

  it("supports global shortcuts Cmd+N, Cmd+B, Cmd+Shift+B, and Cmd+L", async () => {
    listSessions.mockResolvedValue([
      { session_id: "s1", title: "First", status: "idle", warnings: [] },
    ]);
    const el = new MetamongApp();
    document.body.append(el);
    await el.updateComplete;
    await Promise.resolve();
    await el.updateComplete;

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", metaKey: true }));
    await Promise.resolve();
    expect(newSession).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", metaKey: true }));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("aside.sidebar")).toBeNull();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "B", metaKey: true, shiftKey: true }));
    await el.updateComplete;
    expect(
      (el.shadowRoot?.querySelector("metamong-session") as { panelOpen?: boolean } | null)
        ?.panelOpen,
    ).toBe(false);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "l", metaKey: true }));
    await el.updateComplete;
    expect(
      (el.shadowRoot?.querySelector("metamong-session") as { panelOpen?: boolean } | null)
        ?.panelOpen,
    ).toBe(true);
  });

  it("filters sessions via sidebar search and supports inline double-click rename", async () => {
    listSessions.mockResolvedValue([
      { session_id: "s1", title: "Alpha", status: "idle", warnings: [] },
      { session_id: "s2", title: "Beta", status: "idle", warnings: [] },
    ]);
    const el = new MetamongApp();
    document.body.append(el);
    await el.updateComplete;
    await Promise.resolve();
    await el.updateComplete;

    const search = el.shadowRoot?.querySelector(".session-search") as HTMLInputElement | null;
    expect(search).not.toBeNull();
    if (search) {
      search.value = "Bet";
      search.dispatchEvent(new Event("input"));
    }
    await el.updateComplete;

    const titles = Array.from(el.shadowRoot?.querySelectorAll(".s-title") ?? []).map(
      (n) => n.textContent,
    );
    expect(titles).toEqual(["Beta"]);

    const titleEl = el.shadowRoot?.querySelector(".s-title") as HTMLElement | null;
    titleEl?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await el.updateComplete;

    const renameInput = el.shadowRoot?.querySelector(".s-rename-input") as HTMLInputElement | null;
    expect(renameInput).not.toBeNull();
    if (renameInput) {
      renameInput.value = "Renamed Beta";
      renameInput.dispatchEvent(new Event("input"));
      renameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    }
    await el.updateComplete;

    expect(el.shadowRoot?.querySelector(".s-title")?.textContent).toBe("Renamed Beta");
  });

  it("supports Cmd+K command palette, Cmd+/ shortcuts modal, Cmd+Shift+F focus mode, and session pinning", async () => {
    listSessions.mockResolvedValue([
      { session_id: "s1", title: "Alpha", status: "idle", warnings: [] },
      { session_id: "s2", title: "Beta", status: "idle", warnings: [] },
    ]);
    const el = new MetamongApp();
    document.body.append(el);
    await el.updateComplete;
    await Promise.resolve();
    await el.updateComplete;

    // Pin Beta so it moves to top
    const pinButtons = el.shadowRoot?.querySelectorAll<HTMLButtonElement>(".pin-btn") ?? [];
    expect(pinButtons.length).toBe(2);
    pinButtons[1].click();
    await el.updateComplete;
    const titles = Array.from(el.shadowRoot?.querySelectorAll(".s-title") ?? []).map(
      (n) => n.textContent,
    );
    expect(titles).toEqual(["Beta", "Alpha"]);

    // Cmd+K opens command palette, Escape closes it
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("metamong-command-palette")).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("metamong-command-palette")).toBeNull();

    // Cmd+/ opens shortcuts modal, Escape closes it
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "/", metaKey: true }));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("metamong-shortcuts-modal")).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("metamong-shortcuts-modal")).toBeNull();

    // Cmd+Shift+F toggles dashboard focus mode
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "F", metaKey: true, shiftKey: true }));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".exit-focus-btn")).not.toBeNull();
    expect(el.shadowRoot?.querySelector("aside.sidebar")).toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".exit-focus-btn")).toBeNull();
  });

  it("tags sessions and filters by tag chip", async () => {
    listSessions.mockResolvedValue([
      { session_id: "s1", title: "Alpha", status: "idle", warnings: [] },
      { session_id: "s2", title: "Beta", status: "idle", warnings: [] },
    ]);
    const el = new MetamongApp();
    document.body.append(el);
    await el.updateComplete;
    await Promise.resolve();
    await el.updateComplete;

    const tagBtns = el.shadowRoot?.querySelectorAll<HTMLButtonElement>(".tag-btn") ?? [];
    expect(tagBtns.length).toBe(2);
    tagBtns[0].click();
    await el.updateComplete;

    const tagInput = el.shadowRoot?.querySelector<HTMLInputElement>(".s-tag-input");
    expect(tagInput).not.toBeNull();
    if (!tagInput) return;
    tagInput.value = "Ops, Urgent";
    tagInput.dispatchEvent(new Event("input"));
    tagInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    // Simulate blur right after Enter (regression: must not wipe saved tags)
    tagInput.dispatchEvent(new Event("blur"));
    await el.updateComplete;

    const chips = el.shadowRoot?.querySelectorAll<HTMLButtonElement>(".tag-chip") ?? [];
    expect(chips.length).toBe(3); // All, Ops, Urgent
    chips[1].click();
    await el.updateComplete;

    const visibleTitles = Array.from(el.shadowRoot?.querySelectorAll(".s-title") ?? []).map(
      (n) => n.textContent,
    );
    expect(visibleTitles).toEqual(["Alpha"]);

    // Escape cancels tag edit even if blur fires right after
    chips[0].click();
    await el.updateComplete;
    const secondTagBtn = el.shadowRoot?.querySelectorAll<HTMLButtonElement>(".tag-btn")[1];
    secondTagBtn?.click();
    await el.updateComplete;
    const cancelInput = el.shadowRoot?.querySelector<HTMLInputElement>(".s-tag-input");
    if (cancelInput) {
      cancelInput.value = "ShouldNotSave";
      cancelInput.dispatchEvent(new Event("input"));
      cancelInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      cancelInput.dispatchEvent(new Event("blur"));
    }
    await el.updateComplete;
    expect(el.shadowRoot?.textContent).not.toContain("ShouldNotSave");

    // Font scale shortcuts Cmd+= / Cmd- / Cmd+0
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "=", metaKey: true }));
    expect(document.documentElement.style.fontSize).toBe("105%");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "-", metaKey: true }));
    expect(document.documentElement.style.fontSize).toBe("100%");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "=", metaKey: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "0", metaKey: true }));
    expect(document.documentElement.style.fontSize).toBe("100%");
  });
});
