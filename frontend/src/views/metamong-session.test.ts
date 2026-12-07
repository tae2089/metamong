import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "../lib/wails";

const sendMessage = vi.fn(async () => {});

vi.mock("../lib/wails", () => ({
  sendMessage: (...args: unknown[]) => sendMessage(...(args as [])),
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

const { MetamongSession } = await import("./metamong-session");

function makeSession(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    session_id: "s1",
    title: "Orders",
    status: "idle",
    warnings: [],
    ...overrides,
  };
}

describe("metamong-session", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("renders chat and canvas panes without a terminal view", async () => {
    const el = new MetamongSession();
    el.sessionId = "s1";
    el.session = makeSession();
    el.status = "idle";
    el.panelOpen = true;
    document.body.append(el);
    await el.updateComplete;

    const children = Array.from(el.shadowRoot?.querySelector(".workspace")?.children ?? []);
    expect(children[0]?.classList.contains("canvas-pane")).toBe(true);
    expect(children[1]?.classList.contains("splitter")).toBe(true);
    expect(children[2]?.classList.contains("chat-pane")).toBe(true);
    expect(el.shadowRoot?.querySelector("metamong-chat")).not.toBeNull();
    expect(el.shadowRoot?.querySelector("metamong-canvas")).not.toBeNull();
    expect(el.shadowRoot?.querySelector("metamong-terminal")).toBeNull();
  });

  it("resizes the chat panel via the splitter keyboard controls", async () => {
    localStorage.removeItem("metamong.chatPanelWidth");
    const el = new MetamongSession();
    el.sessionId = "s1";
    el.session = makeSession();
    el.status = "idle";
    el.panelOpen = true;
    document.body.append(el);
    await el.updateComplete;

    const splitter = el.shadowRoot?.querySelector(".splitter") as HTMLElement;
    const before = Number(splitter.getAttribute("aria-valuenow"));
    splitter.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    await el.updateComplete;

    const after = Number(splitter.getAttribute("aria-valuenow"));
    expect(after).toBeGreaterThan(before);
  });

  it("forwards canvas-agent-request directly to sendMessage", async () => {
    const el = new MetamongSession();
    el.sessionId = "s1";
    el.session = makeSession();
    el.status = "idle";
    document.body.append(el);
    await el.updateComplete;

    const canvas = el.shadowRoot?.querySelector("metamong-canvas");
    expect(canvas).not.toBeNull();
    const detail: { text: string; result?: Promise<void> } = {
      text: '[canvas] {"action":"explain_order"}',
    };
    canvas?.dispatchEvent(new CustomEvent("canvas-agent-request", { detail }));
    await detail.result;

    expect(sendMessage).toHaveBeenCalledWith("s1", '[canvas] {"action":"explain_order"}');
  });
});
