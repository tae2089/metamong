import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ChatBatch, ChatMessage, PermissionRequest, SessionStatus } from "./wails";

type Listener = (sessionId: string, b: ChatBatch) => void;
const fake = vi.hoisted(() => ({
  interrupt: vi.fn(),
  openLink: vi.fn(() => Promise.resolve()),
  latestReceipt: "",
  childMessages: vi.fn(),
  listeners: new Set<(sessionId: string, b: ChatBatch) => void>(),
  sent: [] as { sessionId: string; text: string }[],
  send: (() => Promise.resolve()) as (sessionId: string, text: string) => Promise<void>,
  list: (() => Promise.resolve([])) as (sessionId: string) => Promise<ChatMessage[]>,
  listed: [] as string[],
  saved: [] as string[],
  save: ((name: string) => Promise.resolve(`/att/${name}`)) as (name: string) => Promise<string>,
  permissions: [] as PermissionRequest[],
  resolved: [] as { requestId: string; decision: string; reason: string }[],
  resolveFails: false,
  catalogFails: false,
}));

vi.mock("./wails", () => ({
  listSubagents: () => Promise.resolve(["a1"]),
  listSubagentMessages: fake.childMessages,
  listCommandCatalog: () =>
    fake.catalogFails
      ? Promise.reject(new Error("catalog unavailable"))
      : Promise.resolve([{ name: "example-skill", kind: "skill", description: "Example" }]),
  searchSessionFiles: () => Promise.resolve(["orders.txt"]),
  interruptSession: fake.interrupt,
  onPermissionsChanged: () => () => undefined,
  listPermissions: () => Promise.resolve(fake.permissions),
  resolvePermission: (_sessionId: string, requestId: string, decision: string, reason: string) => {
    if (fake.resolveFails) return Promise.reject(new Error("Permission expired"));
    fake.resolved.push({ requestId, decision, reason });
    fake.permissions = fake.permissions.filter(({ id }) => id !== requestId);
    return Promise.resolve();
  },
  onChatMessages: (cb: Listener) => {
    fake.listeners.add(cb);
    return () => fake.listeners.delete(cb);
  },
  listMessages: (sessionId: string) => {
    fake.listed.push(sessionId);
    return fake.list(sessionId);
  },
  saveAttachment: (_sessionId: string, file: File) => {
    fake.saved.push(file.name);
    return fake.save(file.name);
  },
  openURL: fake.openLink,
  sendMessage: (sessionId: string, text: string, receiptId = "") => {
    fake.latestReceipt = receiptId;
    fake.sent.push({ sessionId, text });
    return fake.send(sessionId, text);
  },
}));

import "./metamong-chat";
import type { MetamongChat } from "./metamong-chat";
import { changeDisplay, loadDisplay, parseDisplay, type ChatDisplay } from "./chat-display";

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

/** A button's accessible name: its aria-label, or else its text. */
function nameOf(button: Element): string {
  return button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "";
}

/** The last message in the conversation list. */
function lastMessage(el: MetamongChat): Element | undefined {
  return [...(el.shadowRoot?.querySelectorAll("ol li[data-message]") ?? [])].at(-1);
}

function shadowText(el: MetamongChat): string {
  return el.shadowRoot?.textContent ?? "";
}

function button(el: MetamongChat, label: string): HTMLButtonElement {
  const found = [...(el.shadowRoot?.querySelectorAll("button") ?? [])].find(
    (b) => nameOf(b) === label,
  );
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

async function mountWithPermissions(requests: PermissionRequest[]): Promise<MetamongChat> {
  fake.permissions = requests;
  const el = await mount("blocked");
  await vi.waitFor(() => expect(el.shadowRoot?.querySelector("section.permission")).not.toBeNull());
  return el;
}

async function settle(el: MetamongChat) {
  await new Promise((resolve) => setTimeout(resolve));
  await el.updateComplete;
}

function permission(id: string, command: string, extra: Partial<PermissionRequest> = {}) {
  return { id, command, expires_at: new Date().toISOString(), ...extra };
}

/** Opens the context ring by the input and returns the text of its usage panel. */
async function openUsage(el: HTMLElement) {
  const ring = el.shadowRoot?.querySelector("metamong-usage-ring");
  const button = ring?.shadowRoot?.querySelector<HTMLButtonElement>(
    'button[aria-label="컨텍스트 사용량"]',
  );
  if (!ring || !button) throw new Error("no context ring by the input");
  button.click();
  await ring.updateComplete;
  const panel = ring.shadowRoot?.querySelector('[role="group"]');
  if (!panel) throw new Error("usage panel did not open");
  return panel.textContent ?? "";
}

describe("metamong-chat", () => {
  beforeEach(() => {
    fake.latestReceipt = "";
    fake.childMessages
      .mockReset()
      .mockResolvedValue([{ id: "child", role: "assistant", kind: "text", text: "Child answer" }]);
    localStorage.clear();
    fake.listeners.clear();
    fake.sent = [];
    fake.send = () => Promise.resolve();
    fake.list = () => Promise.resolve([]);
    fake.listed = [];
    fake.saved = [];
    fake.save = (name) => Promise.resolve(`/att/${name}`);
    fake.permissions = [];
    fake.resolved = [];
    fake.resolveFails = false;
    fake.catalogFails = false;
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

  it("shows the composer actions as named icon buttons", async () => {
    const el = await mount("working");

    for (const label of ["명령어", "파일 선택", "첨부", "대기 목록에 추가", "보내기"]) {
      const found = button(el, label);
      expect(found.textContent?.trim(), label).toBe("");
      expect(found.title, label).toBe(label);
      expect(found.querySelector("svg"), label).not.toBeNull();
    }
  });

  describe("attachments", () => {
    it("opens the file picker from the plus button", async () => {
      const el = await mount();
      const picker = el.shadowRoot?.querySelector<HTMLInputElement>("input[type=file]");
      let opened = 0;
      picker?.addEventListener("click", (event) => {
        event.preventDefault();
        opened++;
      });

      button(el, "첨부").click();

      expect(opened).toBe(1);
    });

    function paste(el: MetamongChat, data: { files?: File[]; text?: string }) {
      const ev = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "clipboardData", {
        value: { files: data.files ?? [], getData: () => data.text ?? "" },
      });
      input(el).dispatchEvent(ev);
      return ev;
    }

    function chips(el: MetamongChat) {
      return [...(el.shadowRoot?.querySelectorAll("[data-attachment]") ?? [])].map(
        (c) => c.textContent?.trim().replace(/\s+/g, " ") ?? "",
      );
    }

    async function settle(el: MetamongChat) {
      await new Promise((r) => setTimeout(r, 0));
      await el.updateComplete;
    }

    it("sends a pasted image as its saved path after the message", async () => {
      const el = await mount();
      await type(el, "what is this?");

      paste(el, { files: [new File(["png"], "shot.png", { type: "image/png" })] });
      await settle(el);
      expect(chips(el)[0]).toContain("shot.png");
      pressEnter(el);
      await settle(el);

      expect(fake.sent.map((m) => m.text)).toEqual([
        "what is this?\n\nAttached files:\n/att/shot.png",
      ]);
      expect(chips(el)).toEqual([]);
    });

    it("can send attachments without text", async () => {
      const el = await mount();

      paste(el, { files: [new File(["a"], "a.png", { type: "image/png" })] });
      await settle(el);
      pressEnter(el);
      await settle(el);

      expect(fake.sent.map((m) => m.text)).toEqual(["Attached files:\n/att/a.png"]);
    });

    it("collapses a long paste into a chip and appends it when sent", async () => {
      const el = await mount();
      const long = Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n");

      const ev = paste(el, { text: long });
      await settle(el);
      expect(ev.defaultPrevented).toBe(true);
      expect(input(el).value).toBe("");
      expect(chips(el)[0]).toContain("50");
      await type(el, "summarize");
      pressEnter(el);
      await settle(el);

      expect(fake.sent.map((m) => m.text)).toEqual([`summarize\n\n${long}`]);
    });

    it("leaves a short paste to the input box", async () => {
      const el = await mount();

      const ev = paste(el, { text: "short" });

      expect(ev.defaultPrevented).toBe(false);
      expect(chips(el)).toEqual([]);
    });

    it("drops a removed chip from the message", async () => {
      const el = await mount();
      await type(el, "hi");
      paste(el, { files: [new File(["a"], "a.png", { type: "image/png" })] });
      await settle(el);

      el.shadowRoot?.querySelector<HTMLButtonElement>("[data-attachment] button")?.click();
      await el.updateComplete;
      pressEnter(el);
      await settle(el);

      expect(fake.sent.map((m) => m.text)).toEqual(["hi"]);
    });

    it("shows why a file could not be attached", async () => {
      const el = await mount();
      fake.save = () => Promise.reject(new Error("files over 20 MiB cannot be attached"));

      paste(el, { files: [new File(["a"], "big.png", { type: "image/png" })] });
      await settle(el);

      expect(chips(el)).toEqual([]);
      expect(shadowText(el)).toContain("20 MiB");
    });

    it("attaches files chosen with the attach button", async () => {
      const el = await mount();
      const picker = el.shadowRoot?.querySelector<HTMLInputElement>("input[type=file]");
      if (!picker) throw new Error("no file picker");
      Object.defineProperty(picker, "files", { value: [new File(["d"], "doc.pdf")] });

      picker.dispatchEvent(new Event("change"));
      await settle(el);

      expect(fake.saved).toEqual(["doc.pdf"]);
      expect(chips(el)[0]).toContain("doc.pdf");
    });

    it("attaches files dropped on the composer", async () => {
      const el = await mount();
      const drop = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(drop, "dataTransfer", {
        value: { files: [new File(["d"], "dropped.txt")], types: ["Files"] },
      });

      input(el).dispatchEvent(drop);
      await settle(el);

      expect(drop.defaultPrevented).toBe(true);
      expect(chips(el)[0]).toContain("dropped.txt");
    });

    it("says why a file cannot be attached after the session ended", async () => {
      const el = await mount("exited");

      paste(el, { files: [new File(["a"], "a.png", { type: "image/png" })] });
      await settle(el);

      expect(fake.saved).toEqual([]);
      expect(shadowText(el)).toContain("a.png");
    });

    it("shows every file that could not be attached", async () => {
      const el = await mount();
      fake.save = (name) => Promise.reject(new Error(`cannot keep ${name}`));

      paste(el, { files: [new File(["a"], "one.png"), new File(["b"], "two.png")] });
      await settle(el);

      expect(shadowText(el)).toContain("cannot keep one.png");
      expect(shadowText(el)).toContain("cannot keep two.png");
    });

    it("waits for files still being saved before sending", async () => {
      const el = await mount();
      let finish: (path: string) => void = () => {};
      fake.save = () => new Promise<string>((resolve) => (finish = resolve));
      await type(el, "look");

      paste(el, { files: [new File(["a"], "slow.png")] });
      await settle(el);
      pressEnter(el);
      await settle(el);
      expect(fake.sent).toEqual([]);
      finish("/att/slow.png");
      await settle(el);
      pressEnter(el);
      await settle(el);

      expect(fake.sent.map((m) => m.text)).toEqual(["look\n\nAttached files:\n/att/slow.png"]);
    });

    it("keeps the chips when sending fails", async () => {
      const el = await mount();
      fake.send = () => Promise.reject(new Error("session not running"));
      await type(el, "hi");
      paste(el, { files: [new File(["a"], "a.png")] });
      await settle(el);

      pressEnter(el);
      await settle(el);

      expect(input(el).value).toBe("hi");
      expect(chips(el)[0]).toContain("a.png");
    });

    it("can queue a message that has only attachments", async () => {
      const el = await mount("working");
      paste(el, { files: [new File(["a"], "a.png")] });
      await settle(el);

      const queue = [...(el.shadowRoot?.querySelectorAll("button") ?? [])].find(
        (b) => nameOf(b) === "대기 목록에 추가",
      );

      expect(queue?.disabled).toBe(false);
    });
  });

  describe("recalling earlier messages", () => {
    function press(el: MetamongChat, key: "ArrowUp" | "ArrowDown", init: KeyboardEventInit = {}) {
      input(el).dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
      );
      return el.updateComplete;
    }

    async function withHistory() {
      const el = await mount();
      emit([
        text("u1", "user", "first"),
        text("a1", "assistant", "reply"),
        text("u2", "user", "second"),
      ]);
      await el.updateComplete;
      return el;
    }

    it("steps back through sent messages with ArrowUp, newest first", async () => {
      const el = await withHistory();

      await press(el, "ArrowUp");
      expect(input(el).value).toBe("second");
      await press(el, "ArrowUp");
      expect(input(el).value).toBe("first");
      await press(el, "ArrowUp");
      expect(input(el).value).toBe("first");
    });

    it.each(["metaKey", "ctrlKey"])("leaves ArrowUp with %s to the input box", async (key) => {
      const el = await withHistory();

      await press(el, "ArrowUp", { [key]: true });

      expect(input(el).value).toBe("");
    });

    it("returns to the unsent draft after the newest message with ArrowDown", async () => {
      const el = await withHistory();
      await type(el, "draft");
      input(el).setSelectionRange(0, 0);

      await press(el, "ArrowUp");
      await press(el, "ArrowDown");

      expect(input(el).value).toBe("draft");
    });

    it("leaves ArrowUp to the caret when it is not on the first line", async () => {
      const el = await withHistory();
      await type(el, "line one\nline two");
      input(el).setSelectionRange(12, 12);

      await press(el, "ArrowUp");

      expect(input(el).value).toBe("line one\nline two");
    });

    it("keeps an edited recalled message as the new draft", async () => {
      const el = await withHistory();
      await press(el, "ArrowUp");
      await type(el, "second edited");
      input(el).setSelectionRange(0, 0);

      await press(el, "ArrowUp");
      await press(el, "ArrowDown");

      expect(input(el).value).toBe("second edited");
    });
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

  it("names Metamong tools by what they do and other MCP tools by server and tool", async () => {
    const el = await mount();

    emit([
      tool("t1", "mcp__metamong__render_ui"),
      tool("t2", "mcp__metamong__request_input"),
      tool("t3", "mcp__other__search_docs"),
    ]);

    const [render, input, other] = await shown(el);
    expect(render).toContain("화면 그리기");
    expect(input).toContain("입력 요청");
    expect(other).toContain("other · search_docs");
    expect(other).not.toContain("mcp__");
  });

  it("shows what a finished command ran on, how long it took, its exit code and its output", async () => {
    const el = await mount();
    emit([
      {
        ...tool("b1", "Bash", true),
        completed: true,
        detail: "go test ./...",
        output: "FAIL x",
        exit_code: 1,
        duration_ms: 2300,
      },
    ]);
    const [line] = await shown(el);
    expect(line).toContain("go test ./...");
    expect(line).toContain("2초");
    expect(line).toContain("종료 코드 1");
    expect(el.shadowRoot?.querySelector("li.tool pre")?.textContent).toBe("FAIL x");
  });

  it("opens only web search links in the browser and says when one fails", async () => {
    const el = await mount();
    emit([
      {
        ...tool("w1", "WebSearch"),
        completed: true,
        detail: "lit docs",
        links: [
          { title: "Lit", url: "https://lit.dev/" },
          { title: "Script", url: "javascript:alert(1)" },
        ],
      },
    ]);
    await el.updateComplete;
    const results = el.shadowRoot?.querySelector('[aria-label="검색 결과"]');
    const links = [...(results?.querySelectorAll("button") ?? [])];
    expect(links.map((b) => b.textContent?.trim())).toEqual(["Lit"]);
    links[0].click();
    expect(fake.openLink).toHaveBeenCalledWith("https://lit.dev/");

    fake.openLink.mockRejectedValueOnce(new Error("no browser"));
    links[0].click();
    await vi.waitFor(() => expect(el.shadowRoot?.textContent).toContain("링크를 열 수 없습니다"));
  });

  it("lays a finished tool out as icon, name, target, run time and a turning arrow", async () => {
    const el = await mount();
    emit([{ ...tool("b3", "Bash"), completed: true, detail: "ls", duration_ms: 350, output: "a" }]);
    await el.updateComplete;
    const summary = el.shadowRoot?.querySelector("li.tool summary");
    const parts = [...(summary?.children ?? [])];
    expect(parts[0]?.querySelector("svg") ?? null).not.toBeNull();
    expect(parts.map((p) => p.textContent?.trim()).filter(Boolean)).toEqual([
      "Bash",
      "ls",
      "350ms",
    ]);
    expect(parts.at(-1)?.querySelector("svg") ?? null).not.toBeNull();
    expect(el.shadowRoot?.querySelector("li.tool details > .tool-body pre")?.textContent).toBe("a");
  });

  it("gives a running tool a spinner in place of its icon", async () => {
    const el = await mount("working");
    emit([{ ...tool("b4", "Bash"), detail: "sleep 1" }]);
    await el.updateComplete;
    const row = el.shadowRoot?.querySelector("li.tool");
    expect(row?.firstElementChild?.classList.contains("spinner")).toBe(true);
    expect(row?.textContent?.replace(/\s+/g, " ").trim()).toBe("Bash sleep 1");
  });

  it("shows the tool icon, not a spinner, once Claude stops responding", async () => {
    const el = await mount("done");
    emit([{ ...tool("b5", "Bash"), detail: "sleep 1" }]);
    await el.updateComplete;
    const row = el.shadowRoot?.querySelector("li.tool");
    expect(row?.querySelector(".spinner")).toBeNull();
    expect(row?.firstElementChild?.querySelector("svg") ?? null).not.toBeNull();
  });

  it("puts a turning arrow on a tool activity group", async () => {
    const el = await mount();
    emit([
      { ...tool("g1", "Bash"), completed: true },
      { ...tool("g2", "Bash"), completed: true },
    ]);
    await el.updateComplete;
    const summary = el.shadowRoot?.querySelector("li.activity summary");
    expect(summary?.textContent?.trim()).toBe("도구 활동 2건");
    expect(summary?.lastElementChild?.querySelector("svg") ?? null).not.toBeNull();
  });

  it("shows sub-second durations and a zero exit code", async () => {
    const el = await mount();
    emit([
      { ...tool("b2", "Bash"), completed: true, detail: "true", exit_code: 0, duration_ms: 350 },
    ]);
    const [line] = await shown(el);
    expect(line).toContain("350ms");
    expect(line).toContain("종료 코드 0");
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

    // Hidden icons are not text the user sees.
    const row = el.shadowRoot?.querySelector("[data-message]")?.cloneNode(true) as Element;
    row.querySelectorAll('[aria-hidden="true"]').forEach((icon) => icon.remove());
    const line = row.textContent ?? "";
    expect(line).toBe("Bash (실패)");
    expect(line).not.toMatch(/\n/);
    expect(line).toBe(line.trim());
  });

  it("shows Claude's thinking folded, apart from the answer", async () => {
    const el = await mount();
    emit([
      { ...text("t1", "assistant", "check the tests first"), kind: "thinking" },
      text("a1", "assistant", "done"),
    ]);
    await el.updateComplete;

    const thinking = el.shadowRoot?.querySelector<HTMLDetailsElement>("li.thinking details");
    expect(thinking?.open).toBe(false);
    expect(thinking?.querySelector("summary")?.textContent?.trim()).toBe("생각");
    expect(thinking?.textContent).toContain("check the tests first");
    expect(el.shadowRoot?.querySelectorAll(".answer-actions")).toHaveLength(1);
  });

  it("keeps Claude's task list above the input, folded once every task is done", async () => {
    const el = await mount("working");
    const tasks = (items: { id: string; text: string; status: string }[]): ChatMessage => ({
      id: "tasks",
      role: "system",
      kind: "tasks",
      text: "",
      tool_name: "",
      is_error: false,
      tasks: items,
    });
    emit([
      text("u1", "user", "go"),
      tasks([
        { id: "1", text: "read the spec", status: "completed" },
        { id: "2", text: "write tests", status: "in_progress" },
        { id: "3", text: "ship", status: "pending" },
      ]),
    ]);
    await el.updateComplete;

    const panel = () => el.shadowRoot?.querySelector<HTMLDetailsElement>("form details.tasks");
    expect(panel()?.open).toBe(true);
    expect(panel()?.querySelector("summary")?.textContent).toContain("작업 목록 1/3");
    const items = [...(panel()?.querySelectorAll("li") ?? [])];
    expect(items.map((li) => li.dataset.status)).toEqual(["completed", "in_progress", "pending"]);
    expect(items[1].textContent).toContain("write tests");
    expect(lastMessage(el)?.textContent).toContain("go");

    emit([
      tasks([
        { id: "1", text: "read the spec", status: "completed" },
        { id: "2", text: "write tests", status: "completed" },
      ]),
    ]);
    await el.updateComplete;
    expect(panel()?.open).toBe(false);
    expect(panel()?.querySelector("summary")?.textContent).toContain("작업 목록 2/2");

    emit([tasks([])]);
    await el.updateComplete;
    expect(panel()).toBeFalsy();
  });

  describe("background tasks", () => {
    const background = (items: { id: string; name: string }[]): ChatMessage => ({
      id: "background",
      role: "system",
      kind: "background",
      text: "",
      tool_name: "",
      is_error: false,
      background: items,
    });
    const panel = (el: MetamongChat) =>
      el.shadowRoot?.querySelector<HTMLDetailsElement>("form details.background");
    const stop = (el: MetamongChat) =>
      panel(el)?.querySelector<HTMLButtonElement>("li button") ?? null;

    it("lists running tasks above the input and hides the list when none run", async () => {
      const el = await mount();
      emit([
        text("u1", "user", "go"),
        background([
          { id: "b1", name: "npm test" },
          { id: "a1", name: "Research MCP" },
        ]),
      ]);
      await el.updateComplete;
      expect(panel(el)?.querySelector("summary")?.textContent).toContain("백그라운드 작업 2개");
      expect([...(panel(el)?.querySelectorAll("li") ?? [])].map((li) => li.textContent)).toEqual([
        expect.stringContaining("npm test"),
        expect.stringContaining("Research MCP"),
      ]);
      expect(lastMessage(el)?.textContent).toContain("go");

      emit([background([])]);
      await el.updateComplete;
      expect(panel(el)).toBeFalsy();
    });

    it("asks Claude to stop a task and marks the request", async () => {
      const el = await mount();
      emit([background([{ id: "b1", name: "npm test" }])]);
      await el.updateComplete;
      expect(stop(el)?.textContent?.trim()).toBe("중지");
      stop(el)?.click();
      await vi.waitFor(() =>
        expect(fake.sent).toEqual([
          { sessionId: session, text: "Stop the background task b1 with TaskStop." },
        ]),
      );
      await el.updateComplete;
      expect(stop(el)?.textContent?.trim()).toBe("중지 요청함");
      expect(stop(el)?.disabled).toBe(true);
    });

    it("queues the stop request while Claude is responding", async () => {
      const el = await mount("working");
      emit([background([{ id: "b1", name: "npm test" }])]);
      await el.updateComplete;
      stop(el)?.click();
      await el.updateComplete;
      expect(fake.sent).toEqual([]);
      expect(shadowText(el)).toContain("보낼 메시지 대기 목록");
      expect(
        el.shadowRoot?.querySelector<HTMLTextAreaElement>(".queued-drafts textarea")?.value,
      ).toBe("Stop the background task b1 with TaskStop.");
      expect(stop(el)?.disabled).toBe(true);
    });

    it("lets the stop be asked again after the queued request is deleted", async () => {
      const el = await mount("working");
      emit([background([{ id: "b1", name: "npm test" }])]);
      await el.updateComplete;
      stop(el)?.click();
      await el.updateComplete;
      expect(stop(el)?.disabled).toBe(true);
      [...(el.shadowRoot?.querySelectorAll<HTMLButtonElement>(".queued-drafts button") ?? [])]
        .find((b) => nameOf(b) === "삭제")
        ?.click();
      await el.updateComplete;
      expect(stop(el)?.textContent?.trim()).toBe("중지");
      expect(stop(el)?.disabled).toBe(false);
    });

    it("keeps background tasks out of the conversation", async () => {
      const el = await mount();
      emit([text("u1", "user", "go"), background([{ id: "b1", name: "npm test" }])]);
      await el.updateComplete;
      expect(el.shadowRoot?.querySelectorAll("ol li[data-message]").length).toBe(1);
    });

    it("lets the stop be asked again when sending fails", async () => {
      fake.send = () => Promise.reject(new Error("Session gone"));
      const el = await mount();
      emit([background([{ id: "b1", name: "npm test" }])]);
      await el.updateComplete;
      stop(el)?.click();
      await vi.waitFor(() => expect(shadowText(el)).toContain("Session gone"));
      expect(stop(el)?.textContent?.trim()).toBe("중지");
      expect(stop(el)?.disabled).toBe(false);
    });
  });

  it("shows how long Claude has been working and restarts for the next turn", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const el = await mount("idle");
      const status = () =>
        el.shadowRoot?.querySelector(".transcript li[role=status]")?.textContent?.trim();

      el.status = "working";
      await el.updateComplete;
      expect(status()).toBe("Claude 작업 중 · 0초");

      vi.advanceTimersByTime(65_000);
      await el.updateComplete;
      expect(status()).toBe("Claude 작업 중 · 1분 05초");

      el.status = "blocked";
      await el.updateComplete;
      el.status = "working";
      vi.advanceTimersByTime(1_000);
      await el.updateComplete;
      expect(status()).toBe("Claude 작업 중 · 1분 06초");

      el.status = "done";
      await el.updateComplete;
      el.status = "working";
      await el.updateComplete;
      expect(status()).toBe("Claude 작업 중 · 0초");
    } finally {
      vi.useRealTimers();
    }
  });

  it("draws message text as text, not HTML", async () => {
    const el = await mount();

    emit([text("a1", "assistant", "<img src=x onerror=alert(1)>")]);

    expect(await shown(el)).toEqual(["<img src=x onerror=alert(1)>"]);
    expect(el.shadowRoot?.querySelector("img")).toBeNull();
  });

  it("loads an HTTPS image only when requested and leaves local image links inert", async () => {
    const el = await mount();
    emit([
      text(
        "a1",
        "assistant",
        "![Chart](https://example.com/chart.png) ![Local](file:///tmp/local.png)",
      ),
    ]);
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("img")).toBeNull();
    const preview = el.shadowRoot?.querySelector<HTMLButtonElement>(".image-preview button");
    if (!preview) throw new Error("missing image preview control");
    preview.click();
    expect(el.shadowRoot?.querySelector("img")?.getAttribute("src")).toBe(
      "https://example.com/chart.png",
    );
    expect(el.shadowRoot?.querySelector("img")?.getAttribute("referrerpolicy")).toBe("no-referrer");
    preview.click();
    expect(el.shadowRoot?.querySelector("img")).toBeNull();
    expect(shadowText(el)).toContain("![Local](file:///tmp/local.png)");
  });

  it("opens a selected subagent transcript inside the parent conversation", async () => {
    const el = await mount();
    emit([tool("sub", "Agent")]);
    await el.updateComplete;
    const select = el.shadowRoot?.querySelector<HTMLSelectElement>(
      'select[aria-label="하위 에이전트"]',
    );
    if (!select) throw new Error("missing subagent selector");
    const details = select.closest("details");
    if (!details) throw new Error("missing subagent transcript panel");
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
    await vi.waitFor(() => expect(select.options[1]?.value).toBe("a1"));
    select.value = "a1";
    select.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(shadowText(el)).toContain("Child answer"));
    fake.childMessages.mockResolvedValue([
      { id: "child", role: "assistant", kind: "text", text: "Updated child answer" },
    ]);
    await vi.waitFor(() => expect(shadowText(el)).toContain("Updated child answer"), {
      timeout: 3000,
    });
  });

  it("distinguishes a running subagent from a completed subagent", async () => {
    const el = await mount();
    const agent = tool("sub", "Agent");
    emit([agent]);
    await el.updateComplete;
    expect(shadowText(el)).toContain("하위 에이전트 실행 중");
    emit([{ ...agent, completed: true }]);
    await el.updateComplete;
    expect(shadowText(el)).toContain("하위 에이전트 실행 완료");
  });

  it("folds a finished turn's work under a summary line above its answer", async () => {
    const el = await mount("done");
    emit([
      { ...text("u1", "user", "first"), at: "2026-11-20T01:00:00Z" },
      text("n1", "assistant", "checking the files"),
      { ...tool("t1", "Bash"), completed: true },
      { ...text("a1", "assistant", "first answer"), at: "2026-11-20T01:02:14Z" },
      text("u2", "user", "second"),
      text("a2", "assistant", "no tools"),
      text("u3", "user", "third"),
      { ...tool("t3", "Bash"), completed: true },
      text("a3", "assistant", "third answer"),
    ]);
    await el.updateComplete;
    const done = Array.from(el.shadowRoot?.querySelectorAll<HTMLElement>("li.turn-done") ?? []);
    expect(done.map((row) => row.querySelector("summary")?.textContent?.trim())).toEqual([
      "2분 14초 작업 완료",
      "작업 완료",
    ]);
    const work = done[0].querySelector("details");
    expect(work?.open).toBe(false);
    expect(work?.textContent).toContain("checking the files");
    expect(work?.querySelector("li.tool")).not.toBeNull();
    expect(done[0].previousElementSibling?.textContent).toContain("first");
    expect(done[0].nextElementSibling?.textContent).toContain("first answer");
    expect(done[1].nextElementSibling?.textContent).toContain("third answer");
    done[0].querySelector("summary")?.click();
    await el.updateComplete;
    expect(work?.open).toBe(true);
  });

  it("shows no summary line while Claude is still answering the turn", async () => {
    const el = await mount("working");
    emit([
      text("u1", "user", "first"),
      { ...tool("t1", "Bash"), completed: true },
      text("a1", "assistant", "first answer"),
      text("u2", "user", "second"),
      { ...tool("t2", "Bash"), completed: true },
      text("a2", "assistant", "so far"),
    ]);
    await el.updateComplete;
    const done = Array.from(el.shadowRoot?.querySelectorAll(".turn-done") ?? []);
    expect(done).toHaveLength(1);
    expect(done[0].nextElementSibling?.textContent).toContain("first answer");
    const open = Array.from(el.shadowRoot?.querySelectorAll("li.tool") ?? []).filter(
      (row) => !row.closest(".turn-done"),
    );
    expect(open).toHaveLength(1);
  });

  it("marks where new messages start while reading earlier history", async () => {
    const el = await mount();
    emit([text("u1", "user", "question"), text("a1", "assistant", "old reply")]);
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".new-mark")).toBeNull();
    const list = el.shadowRoot?.querySelector("ol");
    if (!list) throw new Error("missing transcript");
    Object.defineProperty(list, "scrollHeight", { value: 200 });
    Object.defineProperty(list, "clientHeight", { value: 50 });
    list.scrollTop = 0;
    list.dispatchEvent(new Event("scroll"));
    emit([text("a2", "assistant", "new reply"), text("a3", "assistant", "another")]);
    await el.updateComplete;
    const mark = el.shadowRoot?.querySelector(".new-mark");
    expect(mark?.textContent?.trim()).toBe("새 메시지");
    expect(mark?.nextElementSibling?.textContent).toContain("new reply");
    await type(el, "next question");
    pressEnter(el);
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".new-mark")).toBeNull();
  });

  const scrollUp = (el: HTMLElement) => {
    const list = el.shadowRoot?.querySelector("ol");
    if (!list) throw new Error("missing transcript");
    Object.defineProperty(list, "scrollHeight", { value: 200, configurable: true });
    Object.defineProperty(list, "clientHeight", { value: 50, configurable: true });
    list.scrollTop = 0;
    list.dispatchEvent(new Event("scroll"));
    return list;
  };

  it("marks the first shown message when a task list update arrives first", async () => {
    const el = await mount();
    emit([text("u1", "user", "question"), text("a1", "assistant", "old reply")]);
    await el.updateComplete;
    scrollUp(el);
    emit([
      {
        id: "tasks",
        role: "system",
        kind: "tasks",
        text: "",
        tool_name: "",
        is_error: false,
        tasks: [{ id: "1", text: "ship", status: "pending" }],
      },
      text("a2", "assistant", "new reply"),
    ]);
    await el.updateComplete;
    const mark = el.shadowRoot?.querySelector(".new-mark");
    expect(mark?.nextElementSibling?.textContent).toContain("new reply");
  });

  it("keeps the new-message mark after returning to the bottom and moves it on the next arrival", async () => {
    const el = await mount();
    emit([text("u1", "user", "question"), text("a1", "assistant", "old reply")]);
    await el.updateComplete;
    const list = scrollUp(el);
    emit([text("a2", "assistant", "first new")]);
    await el.updateComplete;
    list.scrollTop = 150;
    list.dispatchEvent(new Event("scroll"));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".new-mark")?.nextElementSibling?.textContent).toContain(
      "first new",
    );
    list.scrollTop = 0;
    list.dispatchEvent(new Event("scroll"));
    emit([text("a3", "assistant", "second new")]);
    await el.updateComplete;
    const marks = el.shadowRoot?.querySelectorAll(".new-mark");
    expect(marks).toHaveLength(1);
    expect(marks?.[0].nextElementSibling?.textContent).toContain("second new");
  });

  it("clears the new-message mark when the transcript is replaced", async () => {
    const el = await mount();
    emit([text("u1", "user", "question"), text("a1", "assistant", "old reply")]);
    await el.updateComplete;
    scrollUp(el);
    emit([text("a2", "assistant", "new reply")]);
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".new-mark")).not.toBeNull();
    emit([text("u9", "user", "other session")], true);
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".new-mark")).toBeNull();
  });

  it("does not fold a turn whose only steps are intermediate text", async () => {
    const el = await mount("done");
    emit([
      text("u1", "user", "question"),
      text("a1", "assistant", "thinking aloud"),
      text("a2", "assistant", "answer"),
    ]);
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".turn-done")).toBeNull();
  });

  it("keeps an opened turn open when new messages arrive", async () => {
    const el = await mount("done");
    emit([
      text("u1", "user", "question"),
      { ...tool("t1", "Bash"), completed: true },
      text("a1", "assistant", "answer"),
    ]);
    await el.updateComplete;
    const summary = el.shadowRoot?.querySelector<HTMLElement>(".turn-done summary");
    summary?.click();
    await el.updateComplete;
    emit([text("u2", "user", "next")]);
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector<HTMLDetailsElement>(".turn-done details")?.open).toBe(true);
  });

  it("shows only the label when the answer is timed before its question", async () => {
    const el = await mount("done");
    emit([
      { ...text("u1", "user", "first"), at: "2026-11-20T01:02:00Z" },
      { ...tool("t1", "Bash"), completed: true },
      { ...text("a1", "assistant", "answer"), at: "2026-11-20T01:00:00Z" },
    ]);
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".turn-done summary")?.textContent?.trim()).toBe(
      "작업 완료",
    );
  });

  it("summarizes file changes separately for each user turn", async () => {
    const el = await mount();
    const edit = (id: string, file: string) => ({
      ...tool(id, "Edit"),
      completed: true,
      edit: { file, before: "old", after: "new" },
      change: { file, added: 2, removed: 1 },
    });
    emit([
      text("u1", "user", "first request"),
      edit("e1", "orders.txt"),
      text("a1", "assistant", "done"),
      edit("e2", "orders.txt"),
      edit("e3", "shipping.txt"),
      text("u2", "user", "second request"),
      edit("e4", "invoice.txt"),
    ]);
    await el.updateComplete;
    const summaries = Array.from(el.shadowRoot?.querySelectorAll(".turn-edits") ?? []);
    expect(summaries.map((item) => item.querySelector("summary")?.textContent?.trim())).toEqual([
      "파일 변경 2 · +6 −3",
      "파일 변경 1 · +2 −1",
    ]);
    expect(summaries[0].textContent).toContain("+4 −2");
    expect(summaries[0].textContent).toContain("shipping.txt");
    expect(summaries[0].textContent).not.toContain("invoice.txt");
    expect(summaries[1].textContent).toContain("invoice.txt");
  });

  it("renders the recorded file change as text inside the completed edit", async () => {
    const el = await mount();
    emit([
      {
        ...tool("edit", "Edit"),
        completed: true,
        edit: { file: "orders.txt", before: "order\npending", after: "order\n<shipped>" },
      },
    ]);
    await el.updateComplete;
    const detail = el.shadowRoot?.querySelector("li.tool details");
    expect(detail?.textContent).toContain("orders.txt");
    expect(detail?.querySelector(".diff-context")?.textContent).toBe(" order");
    expect(detail?.querySelector(".diff-removed")?.textContent).toBe("-pending");
    expect(detail?.querySelector(".diff-added")?.textContent).toBe("+<shipped>");
    expect(detail?.querySelector("shipped")).toBeNull();
  });

  it("renders reported usage and distinguishes zero from an unavailable window", async () => {
    const el = await mount();
    el.usage = {
      context_window: { context_window_size: 200000, used_percentage: 0 },
      rate_limits: { five_hour: { used_percentage: 21, resets_at: 1780000000 } },
    };
    await el.updateComplete;
    const usage = await openUsage(el);
    expect(usage).toContain("컨텍스트 0%");
    expect(usage).toContain("5시간 사용량 21%");
    expect(usage).not.toContain("7일 사용량");
  });

  it("shows the latest reported context input tokens", async () => {
    const el = await mount();
    emit([
      { ...text("a1", "assistant", "first"), context_input_tokens: 60 },
      { ...text("a2", "assistant", "second"), context_input_tokens: 90 },
    ]);
    await el.updateComplete;
    expect(await openUsage(el)).toContain("최근 요청 입력 · 90 토큰");
  });

  it("asks for context details from the ring only while Claude is idle", async () => {
    const el = await mount();
    el.status = "idle";
    emit([{ ...text("a1", "assistant", "first"), context_input_tokens: 90 }]);
    await el.updateComplete;
    let asked = 0;
    el.addEventListener("open-context", () => asked++);
    await openUsage(el);
    const ring = el.shadowRoot?.querySelector("metamong-usage-ring");
    const details = () =>
      [...(ring?.shadowRoot?.querySelectorAll("button") ?? [])].find(
        (button) => nameOf(button) === "컨텍스트 상세",
      );

    details()?.click();
    expect(asked).toBe(1);

    el.status = "working";
    await el.updateComplete;
    await openUsage(el);
    expect(details()?.disabled).toBe(true);
  });

  it("highlights known code languages and keeps code text literal", async () => {
    const el = await mount();
    emit([text("a1", "assistant", "\x60\x60\x60js\nconst tag = '<script>';\n\x60\x60\x60")]);
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(el.shadowRoot?.querySelector("pre code")?.textContent).toBe("const tag = '<script>';");
    expect(el.shadowRoot?.querySelector("script")).toBeNull();
  });

  it("restores the draft when a session view is recreated", async () => {
    const original = await mount();
    await type(original, "unfinished question");
    original.remove();
    const reopened = await mount();
    expect(input(reopened).value).toBe("unfinished question");
  });

  it("counts new messages while reading earlier history", async () => {
    const el = await mount();
    const list = el.shadowRoot?.querySelector("ol");
    if (!list) throw new Error("missing transcript");
    Object.defineProperty(list, "scrollHeight", { value: 200 });
    Object.defineProperty(list, "clientHeight", { value: 50 });
    list.scrollTop = 0;
    list.dispatchEvent(new Event("scroll"));
    emit([text("new", "assistant", "new reply")]);
    emit([text("new", "assistant", "updated reply")]);
    await el.updateComplete;
    expect(shadowText(el)).toContain("새 메시지 1개");
  });

  it("finds messages without changing the composer draft", async () => {
    const el = await mount();
    emit([text("u1", "user", "order 42"), text("a1", "assistant", "found order")]);
    await type(el, "unfinished question");
    el.openSearch();
    await el.updateComplete;
    const bar = el.shadowRoot?.querySelector("metamong-find-bar");
    await bar?.updateComplete;
    const search = bar?.shadowRoot?.querySelector<HTMLInputElement>('input[type="search"]');
    if (!search) throw new Error("missing message search");
    search.value = "order";
    search.dispatchEvent(new Event("input"));
    await el.updateComplete;
    await bar?.updateComplete;
    expect(bar?.shadowRoot?.querySelector('[role="status"]')?.textContent).toBe("1 / 2");
    expect(input(el).value).toBe("unfinished question");
  });

  it("shows a matching Claude hook receipt before the transcript arrives", async () => {
    const el = await mount();
    await type(el, "track this prompt");
    pressEnter(el);
    await el.updateComplete;
    expect(fake.latestReceipt).not.toBe("");
    el.receivedPromptId = "unrelated";
    await el.updateComplete;
    expect(shadowText(el)).not.toContain("Claude 수신 확인");
    el.receivedPromptId = fake.latestReceipt;
    await vi.waitFor(() => expect(shadowText(el)).toContain("Claude 수신 확인"));
    const pending = el.shadowRoot?.querySelector("li.user");
    expect(pending?.querySelector(".bubble")?.textContent).toBe("track this prompt");
    expect(pending?.querySelector(".bubble [role='status']")).toBeNull();
    emit([text("u1", "user", "track this prompt")]);
    await el.updateComplete;
    expect(el.shadowRoot?.querySelectorAll("li.user")).toHaveLength(1);
  });

  it("shows one user message before and after the transcript confirms it", async () => {
    const el = await mount();
    await type(el, "optimistic sample");
    pressEnter(el);
    await el.updateComplete;
    expect(el.shadowRoot?.querySelectorAll("li.user")).toHaveLength(1);
    expect(shadowText(el)).toContain("optimistic sample");
    emit([text("sent", "user", "optimistic sample")]);
    await el.updateComplete;
    expect(el.shadowRoot?.querySelectorAll("li.user")).toHaveLength(1);
  });

  it.each(["/model", " !echo example", "\u0003/model", "\u009b!echo example"])(
    "does not queue Claude control input %s",
    async (value) => {
      const el = await mount("working");
      await type(el, value);
      const queue = Array.from(el.shadowRoot?.querySelectorAll("button") ?? []).find(
        (item) => nameOf(item) === "대기 목록에 추가",
      );
      expect(queue?.disabled).toBe(true);
      queue?.click();
      await el.updateComplete;
      expect(el.shadowRoot?.querySelector(".queued-drafts")).toBeNull();
      expect(input(el).value).toBe(value);
    },
  );

  it("shows a code block as a card with its language and icon actions", async () => {
    const writes: string[] = [];
    let fail = false;
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (value: string) =>
          fail ? Promise.reject(new Error("denied")) : (writes.push(value), Promise.resolve()),
      },
    });
    onTestFinished(() => {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    });
    const el = await mount("done");
    emit([text("a1", "assistant", "Run:\n```ts\nconst a = 1;\n```\n```\nplain\n```")]);
    await el.updateComplete;
    const card = el.shadowRoot?.querySelector(".code-block") ?? null;
    expect(card?.querySelector(".code-header small")?.textContent).toBe("ts");
    const actions = [...(card?.querySelectorAll<HTMLButtonElement>(".code-header button") ?? [])];
    expect(actions.map(nameOf)).toEqual(["코드 복사", "줄바꿈"]);
    for (const action of actions) {
      expect(action.querySelector("svg")).not.toBeNull();
      expect(action.title).toBe(nameOf(action));
      expect(action.textContent?.trim()).toBe("");
    }
    actions[0].click();
    await vi.waitFor(() => expect(nameOf(actions[0])).toBe("복사됨"));
    expect(actions[0].title).toBe("복사됨");
    expect(writes).toEqual(["const a = 1;"]);
    expect(actions[0].querySelector(".when-copied")).not.toBeNull();
    expect(actions[0].classList.contains("copied")).toBe(true);
    actions[1].click();
    expect(actions[1].getAttribute("aria-pressed")).toBe("true");
    actions[1].click();
    expect(actions[1].getAttribute("aria-pressed")).toBe("false");

    const plain = el.shadowRoot?.querySelectorAll(".code-block")[1] ?? null;
    expect(plain?.querySelector(".code-header small")?.textContent).toBe("");
    const plainCopy = plain?.querySelector<HTMLButtonElement>(".code-header button");
    fail = true;
    plainCopy?.click();
    await vi.waitFor(() => expect(plainCopy && nameOf(plainCopy)).toBe("복사 실패"));
    expect(plainCopy?.classList.contains("copied")).toBe(false);
    expect(writes).toEqual(["const a = 1;"]);
  });

  it("shows a command list failure inside the open slash menu", async () => {
    fake.catalogFails = true;
    const el = await mount("done");
    await type(el, "/");
    const menu = el.shadowRoot?.querySelector('[role="listbox"]');
    await vi.waitFor(() =>
      expect(menu?.querySelector('[role="status"]')?.textContent).toBe(
        "Claude 명령 목록을 불러올 수 없습니다.",
      ),
    );
    expect(el.shadowRoot?.querySelectorAll('[role="status"]').length).toBe(1);
  });

  it("shows queued messages as a compact card with icon actions", async () => {
    const el = await mount("working");
    await type(el, "queued request");
    button(el, "대기 목록에 추가").click();
    await el.updateComplete;
    const card = el.shadowRoot?.querySelector(".queued-drafts") ?? null;
    expect(card).not.toBeNull();
    const summary = card?.querySelector("summary") ?? null;
    expect(summary?.querySelector(".queue-icon svg") ?? null).not.toBeNull();
    expect(summary?.querySelector(".chevron svg") ?? null).not.toBeNull();
    expect(summary?.textContent?.replace(/\s+/g, " ").trim()).toBe("보낼 메시지 대기 목록 · 1건");
    const row = card?.querySelector(".queued-item") ?? null;
    expect(row?.querySelector("textarea")?.getAttribute("rows")).toBe("1");
    const actions = [...(row?.querySelectorAll<HTMLButtonElement>(".queued-actions button") ?? [])];
    expect(actions.map(nameOf)).toEqual([
      "지금 보내기",
      "응답에 끼워 넣기",
      "입력창으로",
      "위로",
      "아래로",
      "삭제",
    ]);
    for (const action of actions) {
      expect(action.querySelector("svg")).not.toBeNull();
      expect(action.title).toBe(nameOf(action));
      expect(action.textContent?.trim()).toBe("");
    }
  });

  it("sends a queued message directly while keeping the composer draft", async () => {
    const el = await mount("working");
    await type(el, "queued request");
    const button = (label: string) =>
      Array.from(el.shadowRoot?.querySelectorAll("button") ?? []).find(
        (item) => nameOf(item) === label,
      );
    button("대기 목록에 추가")?.click();
    await type(el, "second queued request");
    button("대기 목록에 추가")?.click();
    await type(el, "keep editing");
    el.status = "done";
    await el.updateComplete;
    button("지금 보내기")?.click();
    await vi.waitFor(() =>
      expect(fake.sent).toEqual([{ sessionId: session, text: "queued request" }]),
    );
    expect(input(el).value).toBe("keep editing");
    await vi.waitFor(() => expect(shadowText(el)).toContain("수신 확인 중"));
    expect(shadowText(el)).toContain("보낼 메시지 대기 목록");
    expect(button("삭제")?.disabled).toBe(true);
    el.receivedPromptId = fake.latestReceipt;
    await vi.waitFor(() => expect(shadowText(el)).toContain("보낼 메시지 대기 목록 · 1건"));
    expect(button("지금 보내기")?.disabled).toBe(true);
    el.completedPromptId = "unrelated";
    await el.updateComplete;
    expect(button("지금 보내기")?.disabled).toBe(true);
    el.completedPromptId = fake.latestReceipt;
    await el.updateComplete;
    expect(button("지금 보내기")?.disabled).toBe(false);
  });

  describe("display settings", () => {
    // The gear menu (metamong-display-menu) picks the values; the chat follows them.
    const list = (el: MetamongChat) => el.shadowRoot?.querySelector<HTMLElement>("ol");
    const choose = (field: keyof ChatDisplay, value: string) =>
      changeDisplay(parseDisplay({ ...loadDisplay(), [field]: value }));

    it("starts at the normal size and width", async () => {
      const el = await mount();

      expect(list(el)?.style.fontSize).toBe("13px");
      expect(list(el)?.style.getPropertyValue("--chat-width")).toBe("72ch");
    });

    it("applies a choice to every open chat and keeps it for the next one", async () => {
      const first = await mount();
      const second = await mount();

      choose("fontSize", "large");
      choose("width", "wide");
      await first.updateComplete;
      await second.updateComplete;

      for (const el of [first, second]) {
        expect(list(el)?.style.fontSize).toBe("15px");
        expect(list(el)?.style.getPropertyValue("--chat-width")).toBe("100%");
        const form = el.shadowRoot?.querySelector("form");
        expect(form?.style.fontSize).toBe("15px");
        expect(form?.style.getPropertyValue("--chat-width")).toBe("100%");
      }
      document.body.replaceChildren();
      const later = await mount();
      expect(list(later)?.style.fontSize).toBe("15px");
      expect(list(later)?.style.getPropertyValue("--chat-width")).toBe("100%");
    });

    it("falls back to the defaults for a stored value it does not know", async () => {
      localStorage.setItem(
        "metamong.chat-display",
        JSON.stringify({ fontSize: "huge", width: "narrow" }),
      );
      const el = await mount();

      expect(list(el)?.style.fontSize).toBe("13px");
      expect(list(el)?.style.getPropertyValue("--chat-width")).toBe("60ch");
    });

    it("falls back to the defaults for a stored value it cannot read", async () => {
      localStorage.setItem("metamong.chat-display", "{");
      const el = await mount();

      expect(list(el)?.style.fontSize).toBe("13px");
      expect(list(el)?.style.getPropertyValue("--chat-width")).toBe("72ch");
    });

    it("still applies a choice when saving it fails", async () => {
      const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new Error("quota");
      });
      try {
        const el = await mount();
        choose("fontSize", "small");
        await el.updateComplete;

        expect(list(el)?.style.fontSize).toBe("12px");
      } finally {
        setItem.mockRestore();
      }
    });
  });

  describe("jump to my message", () => {
    const jump = (el: MetamongChat) =>
      el.shadowRoot?.querySelector<HTMLElement>('nav[aria-label="내 메시지로 이동"]');
    const marks = (el: MetamongChat) =>
      Array.from(jump(el)?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    const choices = (el: MetamongChat) => marks(el).map((mark) => mark.getAttribute("aria-label"));

    it("lists my messages by their first line", async () => {
      const el = await mount();
      emit([
        text("u1", "user", "\n  fix the login page\nmore detail"),
        text("a1", "assistant", "done"),
        text("u2", "user", "x".repeat(70)),
        text("a2", "assistant", "done"),
      ]);
      await el.updateComplete;

      expect(choices(el)).toEqual(["1. fix the login page", `2. ${"x".repeat(60)}\u2026`]);
    });

    it("stays hidden with fewer than two messages of mine", async () => {
      const el = await mount();
      emit([text("u1", "user", "only one"), text("a1", "assistant", "done")]);
      await el.updateComplete;

      expect(jump(el)).toBeFalsy();
    });

    it("scrolls to and focuses the chosen message", async () => {
      const scrolled: string[] = [];

      const hadScroll = "scrollIntoView" in Element.prototype;
      Element.prototype.scrollIntoView ??= () => undefined;
      const scroll = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
        this: Element,
      ) {
        scrolled.push(this.getAttribute("data-chat-id") ?? "");
      });
      try {
        const el = await mount();
        emit([
          text("u1", "user", "first"),
          text("a1", "assistant", "ok"),
          text("u2", "user", "second"),
        ]);
        await el.updateComplete;
        const first = marks(el).find((mark) => mark.getAttribute("aria-label") === "1. first");
        if (!first) throw new Error("no mark for the first message");

        first.click();
        await el.updateComplete;

        expect(scrolled).toContain("u1");
        expect(el.shadowRoot?.activeElement?.getAttribute("data-chat-id")).toBe("u1");
      } finally {
        scroll.mockRestore();
        if (!hadScroll) Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      }
    });
  });

  describe("long user messages", () => {
    const button = (el: MetamongChat, label: string) =>
      Array.from(el.shadowRoot?.querySelectorAll("button") ?? []).find(
        (item) => nameOf(item) === label,
      );
    const userText = (el: MetamongChat) =>
      el.shadowRoot?.querySelector<HTMLElement>("li.user .message-text");

    it("folds a long message and unfolds it on request", async () => {
      const el = await mount();
      emit([
        text("u1", "user", Array.from({ length: 12 }, (_, i) => `line ${String(i)}`).join("\n")),
      ]);
      await el.updateComplete;
      expect(userText(el)?.classList.contains("folded")).toBe(true);
      expect(button(el, "전체 보기")?.closest(".bubble")).not.toBeNull();

      button(el, "전체 보기")?.click();
      await el.updateComplete;

      expect(userText(el)?.classList.contains("folded")).toBe(false);
      button(el, "접기")?.click();
      await el.updateComplete;
      expect(userText(el)?.classList.contains("folded")).toBe(true);
    });

    it.each([
      ["601 characters", "a".repeat(601), true],
      ["600 characters", "a".repeat(600), false],
      ["11 lines", Array.from({ length: 11 }, () => "x").join("\n"), true],
      ["10 lines", Array.from({ length: 10 }, () => "x").join("\n"), false],
    ])("folds a message of %s only when long", async (_name, body, folds) => {
      const el = await mount();
      emit([text("u1", "user", body)]);
      await el.updateComplete;

      expect(button(el, "전체 보기") !== undefined).toBe(folds);
    });

    it("unfolds a message when find moves to a match hidden in it", async () => {
      const el = await mount();
      const lines = Array.from({ length: 12 }, (_, i) => `line ${String(i)}`);
      lines[11] = "the needle";
      emit([text("u1", "user", lines.join("\n"))]);
      el.openSearch();
      await el.updateComplete;
      const bar = el.shadowRoot?.querySelector("metamong-find-bar");
      await bar?.updateComplete;
      const search = bar?.shadowRoot?.querySelector<HTMLInputElement>('input[type="search"]');
      if (!search) throw new Error("missing message search");

      search.value = "needle";
      search.dispatchEvent(new Event("input"));
      await el.updateComplete;

      await vi.waitFor(() => expect(userText(el)?.classList.contains("folded")).toBe(false));
    });

    it("leaves a short message and Claude's answers open", async () => {
      const el = await mount();
      emit([
        text("u1", "user", "short\nquestion"),
        text("a1", "assistant", Array.from({ length: 12 }, () => "answer").join("\n")),
      ]);
      await el.updateComplete;

      expect(button(el, "전체 보기")).toBeUndefined();
      expect(el.shadowRoot?.querySelector(".folded")).toBeNull();
    });
  });

  describe("steering a queued message", () => {
    const button = (el: MetamongChat, label: string) =>
      Array.from(el.shadowRoot?.querySelectorAll("button") ?? []).find(
        (item) => nameOf(item) === label,
      );

    it("sends a queued message into the running response and keeps the draft", async () => {
      const el = await mount("working");
      await type(el, "also check the logs");
      button(el, "대기 목록에 추가")?.click();
      await type(el, "keep editing");

      button(el, "응답에 끼워 넣기")?.click();

      await vi.waitFor(() =>
        expect(fake.sent).toEqual([{ sessionId: session, text: "also check the logs" }]),
      );
      expect(input(el).value).toBe("keep editing");
      el.receivedPromptId = fake.latestReceipt;
      await vi.waitFor(() => expect(shadowText(el)).not.toContain("보낼 메시지 대기 목록"));
    });

    it("does not wait for the response to end before the next send", async () => {
      const el = await mount("working");
      await type(el, "first");
      button(el, "대기 목록에 추가")?.click();
      await type(el, "second");
      button(el, "대기 목록에 추가")?.click();
      button(el, "응답에 끼워 넣기")?.click();
      await vi.waitFor(() => expect(fake.sent).toHaveLength(1));
      el.receivedPromptId = fake.latestReceipt;
      await vi.waitFor(() => expect(shadowText(el)).toContain("보낼 메시지 대기 목록 · 1건"));

      el.status = "done";
      await el.updateComplete;

      expect(button(el, "지금 보내기")?.disabled).toBe(false);
    });

    it("offers steering only while Claude is responding", async () => {
      const el = await mount("working");
      await type(el, "later");
      button(el, "대기 목록에 추가")?.click();
      await el.updateComplete;
      expect(button(el, "응답에 끼워 넣기")?.disabled).toBe(false);

      el.status = "blocked";
      await el.updateComplete;
      expect(button(el, "응답에 끼워 넣기")).toBeUndefined();
      el.status = "done";
      await el.updateComplete;
      expect(button(el, "응답에 끼워 넣기")).toBeUndefined();
      el.status = "idle";
      await el.updateComplete;
      expect(button(el, "응답에 끼워 넣기")).toBeUndefined();
    });

    it("does not steer another item before Claude confirms the previous one", async () => {
      const el = await mount("working");
      await type(el, "first");
      button(el, "대기 목록에 추가")?.click();
      await type(el, "second");
      button(el, "대기 목록에 추가")?.click();
      button(el, "응답에 끼워 넣기")?.click();
      await vi.waitFor(() => expect(fake.sent).toHaveLength(1));
      await el.updateComplete;

      const steers = Array.from(el.shadowRoot?.querySelectorAll("button") ?? []).filter(
        (item) => nameOf(item) === "응답에 끼워 넣기",
      );
      expect(steers.map((b) => b.disabled)).toEqual([true, true]);
    });

    it("keeps the item to retry when steering fails", async () => {
      let failed = 0;
      fake.send = () => {
        failed++;
        return Promise.reject(new Error("session not running"));
      };
      const el = await mount("working");
      await type(el, "retry me");
      button(el, "대기 목록에 추가")?.click();
      await el.updateComplete;

      button(el, "응답에 끼워 넣기")?.click();

      await vi.waitFor(() => expect(failed).toBe(1));
      await settle(el);
      expect(button(el, "응답에 끼워 넣기")?.disabled).toBe(false);
      expect(shadowText(el)).toContain("보낼 메시지 대기 목록 · 1건");
    });
  });

  it("allows manual recovery when an acknowledged queue item has no completion event", async () => {
    localStorage.setItem(
      `metamong.chat.queue.${session}`,
      JSON.stringify({
        drafts: [{ text: "next request" }],
        awaitingCompletion: "acknowledged",
      }),
    );
    const el = await mount("working");
    const button = (label: string) =>
      Array.from(el.shadowRoot?.querySelectorAll("button") ?? []).find(
        (item) => nameOf(item) === label,
      );
    expect(button("종료 확인 중단")).toBeUndefined();
    el.status = "done";
    await el.updateComplete;
    expect(button("지금 보내기")?.disabled).toBe(true);
    expect(button("종료 확인 중단")).toBeDefined();
    button("종료 확인 중단")?.click();
    await el.updateComplete;
    expect(button("지금 보내기")?.disabled).toBe(false);
    expect(fake.sent).toHaveLength(0);
  });

  it("recovers an unconfirmed queue item restored from storage without resending it", async () => {
    localStorage.setItem(
      `metamong.chat.queue.${session}`,
      JSON.stringify({
        drafts: [{ text: "recover me", receiptId: "missing" }],
        awaitingCompletion: "missing",
      }),
    );
    const el = await mount("done");
    const recover = Array.from(el.shadowRoot?.querySelectorAll("button") ?? []).find(
      (item) => nameOf(item) === "수신 확인 중단",
    );
    expect(recover).toBeDefined();
    recover?.click();
    await el.updateComplete;
    expect(shadowText(el)).not.toContain("이전 대기 메시지의 응답 종료 확인 중");
    expect(fake.sent).toHaveLength(0);
  });

  it("unlocks an unconfirmed queue item for manual recovery when Claude exits", async () => {
    const el = await mount("working");
    const button = (label: string) =>
      Array.from(el.shadowRoot?.querySelectorAll("button") ?? []).find(
        (item) => nameOf(item) === label,
      );
    await type(el, "queued request");
    button("대기 목록에 추가")?.click();
    el.status = "done";
    await el.updateComplete;
    button("지금 보내기")?.click();
    await vi.waitFor(() => expect(shadowText(el)).toContain("수신 확인 중"));
    el.status = "exited";
    await el.updateComplete;
    expect(button("지금 보내기")?.disabled).toBe(true);
    expect(button("입력창으로")?.disabled).toBe(false);
    expect(fake.sent).toHaveLength(1);
  });

  it("keeps a queued message unsent when Claude finishes and lets the user restore it", async () => {
    const el = await mount("working");
    await type(el, "next message");
    const button = Array.from(el.shadowRoot?.querySelectorAll("button") ?? []).find(
      (item) => nameOf(item) === "대기 목록에 추가",
    );
    if (!button) throw new Error("missing queue button");
    button.click();
    await el.updateComplete;
    expect(input(el).value).toBe("");
    expect(
      el.shadowRoot?.querySelector<HTMLTextAreaElement>('textarea[aria-label="대기 메시지 1"]')
        ?.value,
    ).toBe("next message");
    el.remove();
    const reopened = await mount("done");
    expect(fake.sent).toEqual([]);
    const restore = Array.from(reopened.shadowRoot?.querySelectorAll("button") ?? []).find(
      (item) => nameOf(item) === "입력창으로",
    );
    restore?.click();
    await reopened.updateComplete;
    expect(input(reopened).value).toBe("next message");
    pressEnter(reopened);
    expect(fake.sent).toEqual([{ sessionId: session, text: "next message" }]);
  });

  it("sends the typed text on Enter and clears the input", async () => {
    const el = await mount();
    await type(el, "draw a chart");

    pressEnter(el);

    await vi.waitFor(() => expect(input(el).value).toBe(""));
    expect(fake.sent).toEqual([{ sessionId: session, text: "draw a chart" }]);
  });

  it("shows Claude's progress at the end of the conversation and stop in the composer", async () => {
    const el = await mount("working");
    const line = () => el.shadowRoot?.querySelector(".transcript ol > li:last-child[role=status]");
    const composer = el.shadowRoot?.querySelector(".composer");
    const stopIn = () =>
      [...(composer?.querySelectorAll("button") ?? [])].find((b) => nameOf(b) === "응답 중단");

    expect(line()?.textContent).toContain("Claude 작업 중");
    expect(stopIn()?.querySelector("svg")).not.toBeNull();
    expect(
      [...(el.shadowRoot?.querySelectorAll("button") ?? [])].filter(
        (b) => nameOf(b) === "응답 중단",
      ),
    ).toHaveLength(1);

    el.status = "blocked";
    await el.updateComplete;
    expect(line()?.textContent?.trim()).toBe("사용자 응답 대기");
    expect(stopIn()).toBeDefined();

    el.status = "done";
    await el.updateComplete;
    expect(line()).toBeNull();
    expect(stopIn()).toBeUndefined();
  });

  it("can interrupt a running response without losing the draft", async () => {
    const el = await mount("working");
    await type(el, "next message");
    const stop = [...(el.shadowRoot?.querySelectorAll("button") ?? [])].find(
      (button) => nameOf(button) === "응답 중단",
    );
    if (!stop) throw new Error("Missing interrupt button");
    stop.click();
    expect(fake.interrupt).toHaveBeenCalledWith(session);
    expect(input(el).value).toBe("next message");
  });

  it("does not send on Enter while an IME composition is open", async () => {
    const el = await mount();
    await type(el, "한글");

    pressEnter(el, { isComposing: true });

    expect(fake.sent).toEqual([]);
  });

  it.each([
    ["/context", "open-context"],
    ["/fast", "open-fast"],
    ["/permissions", "plan"],
  ])("opens %s in the active session without sending a chat message", async (command, event) => {
    const el = await mount();
    const open = vi.fn();
    el.addEventListener(event, open);
    await type(el, command);
    pressEnter(el);
    expect(open).toHaveBeenCalledOnce();
    expect(fake.sent).toEqual([]);
  });

  it("lists earlier messages for /rewind and forks through the answer before the chosen one", async () => {
    const el = await mount();
    el.canFork = true;
    const forks: string[] = [];
    el.addEventListener("fork-session", (e) => forks.push((e as CustomEvent<string>).detail));
    emit([
      text("u1:0", "user", "first question"),
      text("a1:0", "assistant", "first answer"),
      tool("t1:0", "Read"),
      text("u2:0", "user", "second question"),
      text("a2:0", "assistant", "second answer"),
      text("u3:0", "user", "third question"),
      text("a3:0", "assistant", "third answer"),
    ]);
    await type(el, "/rewind");
    pressEnter(el);
    await el.updateComplete;

    const panel = el.shadowRoot?.querySelector('[aria-label="대화 되감기"]');
    const choices = [...(panel?.querySelectorAll("li button") ?? [])].map((b) =>
      b.textContent?.trim(),
    );
    expect(choices).toEqual(["third question", "second question"]);
    expect(panel?.textContent).toContain("작업 폴더의 파일은 되돌리지 않습니다");
    panel?.querySelector<HTMLButtonElement>("li button")?.click();
    expect(forks).toEqual(["a2:0"]);
    expect(fake.sent).toEqual([]);
  });

  it("offers only user messages that directly follow an answer for /rewind", async () => {
    const el = await mount();
    el.canFork = true;
    emit([
      text("u1:0", "user", "first question"),
      text("a1:0", "assistant", "first answer"),
      text("u2:0", "user", "follow-up"),
      text("u3:0", "user", "second follow-up"),
      text("a2:0", "assistant", "second answer"),
    ]);
    await type(el, "/rewind");
    pressEnter(el);
    await el.updateComplete;

    const panel = el.shadowRoot?.querySelector('[aria-label="대화 되감기"]');
    const choices = [...(panel?.querySelectorAll("li button") ?? [])].map((b) =>
      b.textContent?.trim(),
    );
    expect(choices).toEqual(["follow-up"]);
  });

  it.each([
    ["without a finished conversation record", "done" as SessionStatus, false],
    ["while Claude is responding", "working" as SessionStatus, true],
  ])("does not open /rewind %s", async (_case, status, canFork) => {
    const el = await mount(status);
    el.canFork = canFork;
    emit([text("u1:0", "user", "q"), text("a1:0", "assistant", "a"), text("u2:0", "user", "q2")]);
    await type(el, "/rewind");
    pressEnter(el);
    await el.updateComplete;

    expect(el.shadowRoot?.querySelector('[aria-label="대화 되감기"]')).toBeNull();
  });

  it("rewinds to before a user message from the message itself", async () => {
    const el = await mount();
    el.canFork = true;
    const forks: string[] = [];
    el.addEventListener("fork-session", (e) => forks.push((e as CustomEvent<string>).detail));
    emit([
      text("u1:0", "user", "first question"),
      text("a1:0", "assistant", "first answer"),
      tool("t1:0", "Read"),
      text("u2:0", "user", "second question"),
      text("a2:0", "assistant", "second answer"),
      text("u3:0", "user", "third question"),
    ]);
    await el.updateComplete;

    const rewind = (id: string) =>
      el.shadowRoot?.querySelector<HTMLButtonElement>(
        `li[data-chat-id="${id}"] button[aria-label="이 메시지 전으로 되감기 (새 탭)"]`,
      );
    expect(rewind("u1:0")).toBeNull();
    expect(rewind("u3:0")).not.toBeNull();
    rewind("u2:0")?.click();
    expect(forks).toEqual(["a1:0"]);
    expect(fake.sent).toEqual([]);
  });

  it.each([
    ["while Claude is responding", "working" as SessionStatus, true],
    ["without a conversation record", "done" as SessionStatus, false],
  ])("hides the message rewind button %s", async (_case, status, canFork) => {
    const el = await mount(status);
    el.canFork = canFork;
    emit([text("u1:0", "user", "q"), text("a1:0", "assistant", "a"), text("u2:0", "user", "q2")]);
    await el.updateComplete;

    expect(
      el.shadowRoot?.querySelector('button[aria-label="이 메시지 전으로 되감기 (새 탭)"]'),
    ).toBeNull();
  });

  it("shows when each message was written", async () => {
    const el = await mount();
    emit([
      { ...text("u1:0", "user", "q"), at: "2026-11-20T01:00:00Z" },
      { ...text("a1:0", "assistant", "a"), at: "2026-11-20T01:00:05Z" },
      text("u2:0", "user", "no time"),
      { ...text("u3:0", "user", "bad time"), at: "garbage" },
    ]);
    await el.updateComplete;

    const time = (id: string) =>
      el.shadowRoot?.querySelector<HTMLTimeElement>(`li[data-chat-id="${id}"] time`);
    expect(time("u1:0")?.dateTime).toBe("2026-11-20T01:00:00Z");
    expect(time("u1:0")?.textContent?.trim()).toBe(
      new Date("2026-11-20T01:00:00Z").toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      }),
    );
    expect(time("u1:0")?.title).toBe(new Date("2026-11-20T01:00:00Z").toLocaleString());
    expect(time("a1:0")?.dateTime).toBe("2026-11-20T01:00:05Z");
    expect(time("u2:0")).toBeNull();
    expect(time("u3:0")).toBeNull();
  });

  it("closes the /rewind list without forking", async () => {
    const el = await mount();
    el.canFork = true;
    const forks: string[] = [];
    el.addEventListener("fork-session", (e) => forks.push((e as CustomEvent<string>).detail));
    emit([text("u1:0", "user", "q"), text("a1:0", "assistant", "a"), text("u2:0", "user", "q2")]);
    await type(el, "/rewind");
    pressEnter(el);
    await el.updateComplete;

    const panel = el.shadowRoot?.querySelector('[aria-label="대화 되감기"]');
    [...(panel?.querySelectorAll("button") ?? [])].find((b) => nameOf(b) === "닫기")?.click();
    await el.updateComplete;

    expect(el.shadowRoot?.querySelector('[aria-label="대화 되감기"]')).toBeNull();
    expect(forks).toEqual([]);
  });

  it("says why /rewind has nothing to choose", async () => {
    const el = await mount();
    el.canFork = true;
    emit([text("u1:0", "user", "only question"), text("a1:0", "assistant", "only answer")]);
    await type(el, "/rewind");
    pressEnter(el);
    await el.updateComplete;

    const panel = el.shadowRoot?.querySelector('[aria-label="대화 되감기"]');
    expect(panel?.querySelector("li button")).toBeNull();
    expect(panel?.textContent).toContain("되감을 수 있는 메시지가 없습니다");
  });

  it("shows account usage for /usage without sending a message", async () => {
    const el = await mount();
    el.usage = {
      rate_limits: {
        five_hour: { used_percentage: 21, resets_at: 1780000000 },
        seven_day: { used_percentage: 4 },
      },
    };
    await type(el, "/usage");
    pressEnter(el);
    await el.updateComplete;

    const panel = el.shadowRoot?.querySelector('[aria-label="계정 사용량"]');
    expect(panel?.textContent).toContain("5시간 사용량 21%");
    expect(panel?.textContent).toContain(new Date(1780000000 * 1000).toLocaleString());
    expect(panel?.textContent).toContain("7일 사용량 4%");
    expect(fake.sent).toEqual([]);
  });

  it("says no usage is known before Claude reports it", async () => {
    const el = await mount();
    await type(el, "/usage");
    pressEnter(el);
    await el.updateComplete;

    const panel = el.shadowRoot?.querySelector('[aria-label="계정 사용량"]');
    expect(panel?.textContent).toContain("사용량 정보 없음");
  });

  it("shows Claude's /context report as a context usage card", async () => {
    const el = await mount();
    emit([
      {
        ...text("c1:0", "user", "## Context Usage\n\n**Model:** opus"),
        role: "system",
        kind: "context",
      },
    ]);
    await el.updateComplete;

    const card = el.shadowRoot?.querySelector("[data-message]");
    expect(card?.textContent).toContain("컨텍스트 사용량");
    const bold = [...(card?.querySelectorAll("strong") ?? [])].map((b) => b.textContent);
    expect(bold).toContain("Model:");
  });

  describe("usage limit", () => {
    const limitText = "You've hit your 5-hour limit \u00b7 resets 6:10pm (Asia/Seoul)";
    const limit = (id: string): ChatMessage => ({
      ...text(id, "assistant", limitText),
      kind: "limit",
    });
    const continueButton = (el: MetamongChat) =>
      [...(el.shadowRoot?.querySelectorAll("button") ?? [])].find((b) => nameOf(b) === "계속");

    it("shows Claude's limit text as a notice with a continue button", async () => {
      const el = await mount();
      emit([text("u1", "user", "hi"), limit("l1:0")]);
      await el.updateComplete;

      const notice = el.shadowRoot?.querySelector('[data-message][role="status"]');
      expect(notice?.textContent).toContain("사용량 한도");
      expect(notice?.textContent).toContain(limitText);
      expect(continueButton(el)?.disabled).toBe(false);
    });

    it("sends continue and keeps the draft", async () => {
      const el = await mount();
      emit([limit("l1:0")]);
      await type(el, "half a thought");

      continueButton(el)?.click();
      await el.updateComplete;

      expect(fake.sent.at(-1)).toEqual({ sessionId: session, text: "continue" });
      expect(el.shadowRoot?.querySelector("textarea")?.value).toBe("half a thought");
    });

    it("offers continue only for the last message", async () => {
      const el = await mount();
      emit([limit("l1:0"), text("u2", "user", "later")]);
      await el.updateComplete;

      expect(shadowText(el)).toContain(limitText);
      expect(continueButton(el)).toBeUndefined();
    });

    it("cannot continue while Claude is responding", async () => {
      const el = await mount("working");
      emit([limit("l1:0")]);
      await el.updateComplete;

      expect(continueButton(el)?.disabled).toBe(true);
    });
  });

  describe("reply cut off by quitting", () => {
    const continueButton = (el: MetamongChat) =>
      [...(el.shadowRoot?.querySelectorAll("button") ?? [])].find(
        (b) => nameOf(b) === "다시 열고 이어 하기",
      );

    it("offers to continue only in an ended session cut off mid-reply", async () => {
      const ended = await mount("exited");
      expect(continueButton(ended)).toBeUndefined();

      ended.interrupted = true;
      await ended.updateComplete;
      expect(shadowText(ended)).toContain("앱을 끝낼 때 Claude가 응답 중이었습니다.");
      expect(continueButton(ended)).toBeDefined();

      ended.status = "idle";
      await ended.updateComplete;
      expect(continueButton(ended)).toBeUndefined();
    });

    it("asks the session to reopen and continue, once", async () => {
      const el = await mount("exited");
      el.interrupted = true;
      await el.updateComplete;
      const reopen = vi.fn();
      el.addEventListener("continue-interrupted", reopen);

      continueButton(el)?.click();
      await el.updateComplete;
      continueButton(el)?.click();

      expect(reopen).toHaveBeenCalledOnce();
      expect(continueButton(el)?.disabled).toBe(true);
      expect(fake.sent).toEqual([]);
    });

    it("can try again and sends nothing when the reopen fails", async () => {
      const el = await mount("exited");
      el.interrupted = true;
      await el.updateComplete;
      el.addEventListener("continue-interrupted", (event) =>
        (event as CustomEvent<{ settled: (ok: boolean) => void }>).detail.settled(false),
      );

      continueButton(el)?.click();
      await el.updateComplete;
      expect(continueButton(el)?.disabled).toBe(false);

      el.status = "idle";
      await el.updateComplete;
      await el.updateComplete;
      expect(fake.sent).toEqual([]);
    });

    it("offers to continue again when Claude exits again", async () => {
      const el = await mount("exited");
      el.interrupted = true;
      await el.updateComplete;

      continueButton(el)?.click();
      el.status = "idle";
      await el.updateComplete;
      el.status = "exited";
      await el.updateComplete;

      expect(continueButton(el)?.disabled).toBe(false);
    });
  });

  it("shows compact completion only after the transcript reports it", async () => {
    const el = await mount();
    const open = vi.fn();
    el.addEventListener("compact", open);
    await type(el, "/compact");
    pressEnter(el);
    await el.updateComplete;
    expect(open).toHaveBeenCalledOnce();
    expect(shadowText(el)).not.toContain("대화 요약 완료");
    emit([{ ...text("compact-1", "assistant", ""), role: "system", kind: "compact" }]);
    await el.updateComplete;
    expect(shadowText(el)).toContain("대화 요약 완료");
  });

  it("opens the clear flow without submitting a chat message", async () => {
    const el = await mount();
    const open = vi.fn();
    el.addEventListener("clear", open);
    await type(el, "/clear");
    pressEnter(el);
    expect(open).toHaveBeenCalledOnce();
    expect(fake.sent).toEqual([]);
  });

  it("opens permission mode selection from /plan without sending a message", async () => {
    const el = await mount();
    const open = vi.fn();
    el.addEventListener("plan", open);
    await type(el, "/plan");
    pressEnter(el);
    expect(open).toHaveBeenCalledOnce();
    expect(fake.sent).toEqual([]);
  });

  it("runs a filtered slash command with one Enter", async () => {
    const el = await mount();
    const command = vi.fn();
    el.addEventListener("open-model", command);
    await type(el, "/모델");
    expect(shadowText(el)).toContain("/model");
    expect(shadowText(el)).not.toContain("/mcp");

    pressEnter(el);
    await el.updateComplete;
    expect(input(el).value).toBe("");
    expect(command).toHaveBeenCalledOnce();
    expect(fake.sent).toEqual([]);
  });

  it("inserts a skill without sending it", async () => {
    const el = await mount();
    await type(el, "/example-");
    await vi.waitFor(() => expect(shadowText(el)).toContain("/example-skill"));
    pressEnter(el);
    await el.updateComplete;
    expect(input(el).value).toBe("/example-skill ");
    expect(fake.sent).toEqual([]);
  });

  it("inserts a file reference into the existing draft", async () => {
    const el = await mount();
    await type(el, "Read @ord");
    await vi.waitFor(() => expect(shadowText(el)).toContain("orders.txt"));
    pressEnter(el);
    await el.updateComplete;
    expect(input(el).value).toBe("Read @orders.txt ");
    expect(fake.sent).toEqual([]);
  });

  it("preserves a message draft when opening a command from the button", async () => {
    const el = await mount();
    await type(el, "keep this message");
    button(el, "명령어").click();
    await el.updateComplete;
    expect(button(el, "명령어").getAttribute("aria-expanded")).toBe("true");
    expect(shadowText(el)).toContain("새 대화");
    pressEnter(el);
    await el.updateComplete;
    expect(input(el).value).toBe("keep this message");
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

  it("keeps a draft until the current confirmation ends", async () => {
    const el = await mount("blocked");
    await type(el, "continue after confirmation");

    pressEnter(el);
    await el.updateComplete;

    expect(fake.sent).toEqual([]);
    expect(input(el).value).toBe("continue after confirmation");

    el.status = "done";
    await el.updateComplete;
    pressEnter(el);

    await vi.waitFor(() => expect(input(el).value).toBe(""));
    expect(fake.sent).toEqual([{ sessionId: session, text: "continue after confirmation" }]);
  });

  it("stops listening after it is removed", async () => {
    const el = await mount();

    el.remove();

    expect(fake.listeners.size).toBe(0);
  });

  describe("permission cards", () => {
    it("heads a permission card with a shield and makes the first choice the main one", async () => {
      const el = await mountWithPermissions([
        permission("p1", "npm test", { tool: "Bash", session_allow: true }),
      ]);
      const card = el.shadowRoot?.querySelector("section.permission");
      const head = card?.querySelector("header");
      expect(head?.textContent?.trim()).toBe("Bash 실행 권한");
      expect(head?.querySelector("svg") ?? null).not.toBeNull();
      const actions = [...(card?.querySelectorAll(".actions button") ?? [])];
      expect(actions.map((b) => b.textContent?.trim())).toEqual([
        "이번만 허용",
        "이 명령은 세션 동안 허용",
        "거절",
        "터미널에서 확인",
      ]);
      expect(actions.map((b) => b.classList.contains("primary"))).toEqual([
        true,
        false,
        false,
        false,
      ]);
    });

    it("heads a plan card with a shield and makes approval the main choice", async () => {
      const el = await mountWithPermissions([permission("p1", "Plan", { tool: "ExitPlanMode" })]);
      const card = el.shadowRoot?.querySelector("section.permission");
      expect(card?.querySelector("header svg") ?? null).not.toBeNull();
      const actions = [...(card?.querySelectorAll(".actions button") ?? [])];
      expect(actions.map((b) => b.textContent?.trim())).toEqual([
        "계획 승인",
        "계속 계획",
        "터미널에서 확인",
      ]);
      expect(actions[0]?.classList.contains("primary")).toBe(true);
    });

    it("allows one Bash command for the session and records the decision after the last message", async () => {
      fake.list = () => Promise.resolve([text("u1", "user", "first")]);
      const el = await mountWithPermissions([
        permission("p1", "npm test", { tool: "Bash", session_allow: true }),
      ]);

      button(el, "이 명령은 세션 동안 허용").click();
      await settle(el);
      emit([text("a2", "assistant", "second")]);
      await el.updateComplete;

      expect(fake.resolved).toEqual([{ requestId: "p1", decision: "allow_session", reason: "" }]);
      const transcript = el.shadowRoot?.querySelector("ol")?.textContent ?? "";
      const record = transcript.indexOf("세션 동안 허용함 · Bash · npm test");
      expect(record).toBeGreaterThan(transcript.indexOf("first"));
      expect(record).toBeLessThan(transcript.indexOf("second"));
    });

    it("offers file edits for the session and hides session allow when not offered", async () => {
      const el = await mountWithPermissions([
        permission("p1", "a.txt", { tool: "Edit", session_allow: true }),
        permission("p2", "ls | wc", { tool: "Bash" }),
      ]);

      expect(() => button(el, "파일 편집은 세션 동안 허용")).not.toThrow();
      expect(() => button(el, "이 명령은 세션 동안 허용")).toThrow();
    });

    it("sends the deny reason and shows it in the record", async () => {
      const el = await mountWithPermissions([permission("p1", "rm -rf build", { tool: "Bash" })]);
      const reason = el.shadowRoot?.querySelector<HTMLInputElement>(
        'input[aria-label="거절 사유"]',
      );
      if (!reason) throw new Error("no reason input");

      reason.value = "use the clean task";
      button(el, "거절").click();
      await settle(el);

      expect(fake.resolved).toEqual([
        { requestId: "p1", decision: "deny", reason: "use the clean task" },
      ]);
      expect(shadowText(el)).toContain("거절함 · Bash · rm -rf build");
      expect(shadowText(el)).toContain("사유: use the clean task");
    });

    it("rejects a deny reason over 500 bytes without sending", async () => {
      const el = await mountWithPermissions([permission("p1", "rm x", { tool: "Bash" })]);
      const reason = el.shadowRoot?.querySelector<HTMLInputElement>(
        'input[aria-label="거절 사유"]',
      );
      if (!reason) throw new Error("no reason input");

      reason.value = "가".repeat(167);
      button(el, "거절").click();
      await settle(el);

      expect(fake.resolved).toEqual([]);
      expect(shadowText(el)).toContain("거절 사유는 500바이트까지 쓸 수 있습니다.");
    });

    it("shows a plan as Markdown and sends plan approval", async () => {
      const el = await mountWithPermissions([
        permission("p1", "Plan **one**\n```sh\nnpm test\n```", { tool: "ExitPlanMode" }),
      ]);
      const card = el.shadowRoot?.querySelector('section[aria-label="Claude 계획"]');

      expect(card?.querySelector("strong")?.textContent).toContain("Claude 계획");
      expect(card?.querySelector(".code-block")).not.toBeNull();
      button(el, "계획 승인").click();
      await settle(el);

      expect(fake.resolved).toEqual([{ requestId: "p1", decision: "allow", reason: "" }]);
      expect(shadowText(el)).toContain("계획 승인함");
    });

    it("keeps the card and adds no record when the decision fails", async () => {
      const el = await mountWithPermissions([permission("p1", "npm test", { tool: "Bash" })]);
      fake.resolveFails = true;

      button(el, "이번만 허용").click();
      await settle(el);

      expect(shadowText(el)).toContain("권한 결정을 전달하지 못했습니다");
      expect(shadowText(el)).not.toContain("허용함");
      expect(el.shadowRoot?.querySelector("section.permission")).not.toBeNull();
    });

    it("keeps planning with feedback for Claude", async () => {
      const el = await mountWithPermissions([permission("p1", "Plan", { tool: "ExitPlanMode" })]);
      const feedback = el.shadowRoot?.querySelector<HTMLInputElement>(
        'input[aria-label="계획에 대한 의견"]',
      );
      if (!feedback) throw new Error("no feedback input");

      feedback.value = "add tests first";
      button(el, "계속 계획").click();
      await settle(el);

      expect(fake.resolved).toEqual([
        { requestId: "p1", decision: "deny", reason: "add tests first" },
      ]);
      expect(shadowText(el)).toContain("계속 계획함");
    });
  });
});
