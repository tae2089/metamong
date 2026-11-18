import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatBatch, ChatMessage, SessionStatus } from "./wails";

type Listener = (sessionId: string, b: ChatBatch) => void;
const fake = vi.hoisted(() => ({
  listeners: new Set<(sessionId: string, b: ChatBatch) => void>(),
  sent: [] as { sessionId: string; text: string }[],
  send: (() => Promise.resolve()) as (sessionId: string, text: string) => Promise<void>,
  list: (() => Promise.resolve([])) as (sessionId: string) => Promise<ChatMessage[]>,
  listed: [] as string[],
}));

vi.mock("./wails", () => ({
  onChatMessages: (cb: Listener) => {
    fake.listeners.add(cb);
    return () => fake.listeners.delete(cb);
  },
  listMessages: (sessionId: string) => {
    fake.listed.push(sessionId);
    return fake.list(sessionId);
  },
  sendMessage: (sessionId: string, text: string) => {
    fake.sent.push({ sessionId, text });
    return fake.send(sessionId, text);
  },
}));

import "./metamong-chat";
import type { MetamongChat } from "./metamong-chat";

const session = "s1";

function text(id: string, role: "user" | "assistant", body: string): ChatMessage {
  return { id, role, kind: "text", text: body, tool_name: "", is_error: false };
}

function tool(id: string, name: string, isError = false): ChatMessage {
  return { id, role: "assistant", kind: "tool", text: "", tool_name: name, is_error: isError };
}

function emit(messages: ChatMessage[], replace = false, sessionId = session) {
  fake.listeners.forEach((cb) => cb(sessionId, { replace, messages }));
}

async function mount(status: SessionStatus = "done"): Promise<MetamongChat> {
  const el = document.createElement("metamong-chat");
  el.sessionId = session;
  el.status = status;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

/** Message texts as the user sees them, in order. */
async function shown(el: MetamongChat): Promise<string[]> {
  await el.updateComplete;
  return [...(el.shadowRoot?.querySelectorAll("[data-message]") ?? [])].map(
    (m) => m.textContent?.trim().replace(/\s+/g, " ") ?? "",
  );
}

function input(el: MetamongChat): HTMLTextAreaElement {
  const ta = el.shadowRoot?.querySelector("textarea");
  if (!ta) throw new Error("no input box");
  return ta;
}

async function type(el: MetamongChat, value: string) {
  const ta = input(el);
  ta.value = value;
  ta.dispatchEvent(new Event("input"));
  await el.updateComplete;
}

function pressEnter(el: MetamongChat, init: KeyboardEventInit = {}) {
  input(el).dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
  );
}

function shadowText(el: MetamongChat): string {
  return el.shadowRoot?.textContent ?? "";
}

describe("metamong-chat", () => {
  beforeEach(() => {
    fake.listeners.clear();
    fake.sent = [];
    fake.send = () => Promise.resolve();
    fake.list = () => Promise.resolve([]);
    fake.listed = [];
  });
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("appends new messages and updates known ids in place", async () => {
    const el = await mount();

    emit([text("u1", "user", "hello"), text("a1", "assistant", "hi")]);
    emit([text("a1", "assistant", "hi there"), text("a2", "assistant", "more")]);

    expect(await shown(el)).toEqual(["hello", "hi there", "more"]);
  });

  it("replaces the whole view on a replace batch", async () => {
    const el = await mount();
    emit([text("u1", "user", "old")]);

    emit([text("u9", "user", "new")], true);

    expect(await shown(el)).toEqual(["new"]);
  });

  it("shows the current conversation when it mounts", async () => {
    fake.list = () =>
      Promise.resolve([text("u1", "user", "earlier"), text("a1", "assistant", "reply")]);

    const el = await mount();

    expect(fake.listed).toEqual([session]);
    await vi.waitFor(async () => expect(await shown(el)).toEqual(["earlier", "reply"]));
  });

  it("prefers messages that arrive while the conversation loads", async () => {
    let resolve!: (m: ChatMessage[]) => void;
    fake.list = () => new Promise((r) => (resolve = r));
    const el = await mount();

    emit([text("a1", "assistant", "newer"), text("a2", "assistant", "only by event")]);
    resolve([text("u1", "user", "earlier"), text("a1", "assistant", "older")]);

    await vi.waitFor(async () =>
      expect(await shown(el)).toEqual(["earlier", "newer", "only by event"]),
    );
  });

  it("drops the loaded conversation when a replace batch arrives first", async () => {
    let resolve!: (m: ChatMessage[]) => void;
    fake.list = () => new Promise((r) => (resolve = r));
    const el = await mount();

    emit([text("u9", "user", "new conversation")], true);
    resolve([text("u1", "user", "old conversation")]);
    await Promise.resolve();

    await vi.waitFor(async () => expect(await shown(el)).toEqual(["new conversation"]));
  });

  it("shows a load failure and still applies messages", async () => {
    fake.list = () => Promise.reject(new Error("boom"));
    const el = await mount();

    emit([text("a1", "assistant", "live")]);

    await vi.waitFor(() =>
      expect(el.shadowRoot?.querySelector("[role=alert]")?.textContent).toContain("boom"),
    );
    expect(await shown(el)).toEqual(["live"]);
  });

  it("clears the load failure when a replace batch brings the whole conversation", async () => {
    fake.list = () => Promise.reject(new Error("boom"));
    const el = await mount();
    await vi.waitFor(() => expect(el.shadowRoot?.querySelector("[role=alert]")).not.toBeNull());

    emit([text("u9", "user", "whole conversation")], true);

    await vi.waitFor(() => expect(el.shadowRoot?.querySelector("[role=alert]")).toBeNull());
    expect(await shown(el)).toEqual(["whole conversation"]);
  });

  it("ignores messages of other sessions", async () => {
    const el = await mount();

    emit([text("u1", "user", "not mine")], false, "s2");

    expect(await shown(el)).toEqual([]);
  });

  it("shows a tool message by name and marks a failed one", async () => {
    const el = await mount();

    emit([tool("t1", "Bash"), tool("t2", "Bash", true)]);

    const [ok, failed] = await shown(el);
    expect(ok).toContain("Bash");
    expect(ok).not.toContain("실패");
    expect(failed).toContain("Bash");
    expect(failed).toContain("실패");
  });

  it("names Metamong tools by what they do and other MCP tools by their tool name", async () => {
    const el = await mount();

    emit([
      tool("t1", "mcp__metamong__render_ui"),
      tool("t2", "mcp__metamong__request_input"),
      tool("t3", "mcp__other__search_docs"),
    ]);

    const [render, input, other] = await shown(el);
    expect(render).toContain("화면 그리기");
    expect(input).toContain("입력 요청");
    expect(other).toContain("search_docs");
    expect(other).not.toContain("mcp__");
  });

  it("marks a failed Metamong tool by its meaning", async () => {
    const el = await mount();

    emit([tool("t1", "mcp__metamong__render_ui", true)]);

    expect(await shown(el)).toEqual(["화면 그리기 (실패)"]);
  });

  it("puts no line breaks or edge spaces in a tool message", async () => {
    const el = await mount();

    emit([tool("t1", "Bash", true)]);
    await el.updateComplete;

    const line = el.shadowRoot?.querySelector("[data-message]")?.textContent ?? "";
    expect(line).not.toMatch(/\n/);
    expect(line).toBe(line.trim());
  });

  it("draws message text as text, not HTML", async () => {
    const el = await mount();

    emit([text("a1", "assistant", "<img src=x onerror=alert(1)>")]);

    expect(await shown(el)).toEqual(["<img src=x onerror=alert(1)>"]);
    expect(el.shadowRoot?.querySelector("img")).toBeNull();
  });

  it("sends the typed text on Enter and clears the input", async () => {
    const el = await mount();
    await type(el, "draw a chart");

    pressEnter(el);

    await vi.waitFor(() => expect(input(el).value).toBe(""));
    expect(fake.sent).toEqual([{ sessionId: session, text: "draw a chart" }]);
  });

  it("does not send on Enter while an IME composition is open", async () => {
    const el = await mount();
    await type(el, "한글");

    pressEnter(el, { isComposing: true });

    expect(fake.sent).toEqual([]);
  });

  it("adds a new line instead of sending on Shift+Enter", async () => {
    const el = await mount();
    await type(el, "line");

    pressEnter(el, { shiftKey: true });

    expect(fake.sent).toEqual([]);
  });

  it("does not send blank text", async () => {
    const el = await mount();
    await type(el, "  \n ");

    pressEnter(el);

    expect(fake.sent).toEqual([]);
  });

  it("keeps the text and shows an error when sending fails", async () => {
    fake.send = () => Promise.reject(new Error("session not running"));
    const el = await mount();
    await type(el, "hello");

    pressEnter(el);

    await vi.waitFor(() => expect(shadowText(el)).toContain("session not running"));
    expect(input(el).value).toBe("hello");
  });

  it("asks to confirm in the terminal while blocked", async () => {
    const el = await mount("blocked");
    const asked = vi.fn();
    el.addEventListener("show-terminal", asked);

    expect(shadowText(el)).toContain("터미널에서 확인이 필요합니다");
    const button = [...(el.shadowRoot?.querySelectorAll("button") ?? [])].find((b) =>
      b.textContent?.includes("터미널"),
    );
    button?.click();

    expect(asked).toHaveBeenCalledOnce();
  });

  it("stops listening after it is removed", async () => {
    const el = await mount();

    el.remove();

    expect(fake.listeners.size).toBe(0);
  });
});
