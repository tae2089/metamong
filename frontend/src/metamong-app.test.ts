import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "./wails";

let sessionListener: ((s: SessionInfo) => void) | undefined;
const listSessions = vi.fn<() => Promise<SessionInfo[]>>();
const newSession = vi.fn(async () => "s-new");
const reopenSession = vi.fn(async () => {});
const closeSession = vi.fn(async () => {});

vi.mock("./wails", () => ({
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
  onChatMessages: vi.fn(() => () => {}),
  onPermissionsChanged: vi.fn(() => () => {}),
  onSurfaceChanged: vi.fn(() => () => {}),
  onInputClosed: vi.fn(() => () => {}),
  onFormRejected: vi.fn(() => () => {}),
}));

const { MetamongApp } = await import("./metamong-app");

describe("metamong-app", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
      status: "idle",
      warnings: [],
    });
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("metamong-session")).not.toBeNull();
  });
});
