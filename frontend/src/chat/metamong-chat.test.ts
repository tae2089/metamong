import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ChatBatch,
  ChatMessage,
  ComposerCommand,
  ModelOption,
  PermissionRequest,
  SessionInfo,
} from "../lib/wails";

let chatListener: ((sid: string, batch: ChatBatch) => void) | undefined;
let permListener: ((sid: string) => void) | undefined;

const listMessages = vi.fn<() => Promise<ChatMessage[]>>();
const listPermissions = vi.fn<() => Promise<PermissionRequest[]>>();
const listAvailableModels = vi.fn<() => Promise<ModelOption[]>>();
const listCommandCatalog = vi.fn<() => Promise<ComposerCommand[]>>(async () => []);
const sendMessage = vi.fn(async () => {});
const steerSession = vi.fn(async () => {});
const interruptSession = vi.fn(async () => {});
const runBash = vi.fn(async () => ({
  output: "",
  exitCode: 0,
  cancelled: false,
  truncated: false,
}));
const changeModel = vi.fn(async () => {});
const changePermissionMode = vi.fn(async () => {});
const resolvePermission = vi.fn(async () => {});
const compactSession = vi.fn(async () => {});
const clearSession = vi.fn(async () => {});
const confirmConversationClear = vi.fn(async () => true);
const saveAttachment = vi.fn(async () => "/tmp/att.png");
const listForkMessages = vi.fn(async () => [] as { entryId: string; text: string }[]);
const forkSession = vi.fn(async () => "");
const searchSessionFiles = vi.fn(async () => [] as string[]);

vi.mock("../lib/wails", () => ({
  listMessages: (...args: unknown[]) => listMessages(...(args as [])),
  listPermissions: (...args: unknown[]) => listPermissions(...(args as [])),
  listAvailableModels: (...args: unknown[]) => listAvailableModels(...(args as [])),
  listCommandCatalog: () => listCommandCatalog(),
  sendMessage: (...args: unknown[]) => sendMessage(...(args as [])),
  steerSession: (...args: unknown[]) => steerSession(...(args as [])),
  interruptSession: (...args: unknown[]) => interruptSession(...(args as [])),
  runBash: (...args: unknown[]) => runBash(...(args as [])),
  changeModel: (...args: unknown[]) => changeModel(...(args as [])),
  changePermissionMode: (...args: unknown[]) => changePermissionMode(...(args as [])),
  resolvePermission: (...args: unknown[]) => resolvePermission(...(args as [])),
  compactSession: (...args: unknown[]) => compactSession(...(args as [])),
  clearSession: (...args: unknown[]) => clearSession(...(args as [])),
  confirmConversationClear: () => confirmConversationClear(),
  listForkMessages: (...args: unknown[]) => listForkMessages(...(args as [])),
  forkSession: (...args: unknown[]) => forkSession(...(args as [])),
  searchSessionFiles: (...args: unknown[]) => searchSessionFiles(...(args as [])),
  saveAttachment: (...args: unknown[]) => saveAttachment(...(args as [])),
  copyCanvasRequest: vi.fn(async () => {}),
  openURL: vi.fn(async () => {}),
  onChatMessages: (cb: (sid: string, b: ChatBatch) => void) => {
    chatListener = cb;
    return () => {
      chatListener = undefined;
    };
  },
  onPermissionsChanged: (cb: (sid: string) => void) => {
    permListener = cb;
    return () => {
      permListener = undefined;
    };
  },
}));

const { MetamongChat } = await import("./metamong-chat");

function makeSession(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    session_id: "s1",
    title: "Test",
    status: "idle",
    provider: "anthropic",
    model_id: "claude-sonnet-4",
    model_name: "Claude Sonnet 4",
    thinking_level: "medium",
    permission_mode: "auto",
    warnings: [],
    ...overrides,
  };
}

describe("metamong-chat (Pi RPC)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listMessages.mockResolvedValue([]);
    listPermissions.mockResolvedValue([]);
    listAvailableModels.mockResolvedValue([
      {
        provider: "anthropic",
        id: "claude-sonnet-4",
        name: "Claude Sonnet 4",
        reasoning: true,
        context_window: 200000,
      },
      {
        provider: "openai",
        id: "gpt-5",
        name: "GPT-5",
        reasoning: true,
        context_window: 256000,
      },
    ]);
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  async function mount(session = makeSession()) {
    const el = new MetamongChat();
    el.sessionId = session.session_id;
    el.session = session;
    el.status = session.status;
    document.body.append(el);
    await el.updateComplete;
    await Promise.resolve();
    await el.updateComplete;
    return el;
  }

  it("renders streamed messages, thinking, and tool calls", async () => {
    const el = await mount();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    chatListener?.("s1", {
      replace: true,
      messages: [
        { id: "u1", role: "user", text: "Draw sales chart" },
        {
          id: "a1",
          role: "assistant",
          text: "Here is your chart.",
          thinking: "Planning bar chart",
          streaming: true,
          tools: [{ id: "t1", name: "render_ui", args: "sales", running: false, duration_ms: 42 }],
        },
      ],
    });
    await el.updateComplete;

    expect(el.shadowRoot?.textContent).toContain("Draw sales chart");
    expect(el.shadowRoot?.textContent).toContain("Here is your chart.");
    expect(el.shadowRoot?.textContent).toContain("render_ui");
    expect(el.shadowRoot?.querySelector(".stream-cursor")).not.toBeNull();
  });

  it("sends message via sendMessage and supports steer/stop while working", async () => {
    const el = await mount(makeSession({ status: "idle" }));
    const textarea = el.shadowRoot?.querySelector("textarea") as HTMLTextAreaElement;
    textarea.value = "hello pi";
    textarea.dispatchEvent(new Event("input"));
    await el.updateComplete;

    const sendBtn = el.shadowRoot?.querySelector(".btn-primary") as HTMLButtonElement;
    sendBtn.click();
    await Promise.resolve();
    expect(sendMessage).toHaveBeenCalledWith("s1", "hello pi");

    el.status = "working";
    await el.updateComplete;
    const stopBtn = el.shadowRoot?.querySelector(".btn-danger") as HTMLButtonElement;
    stopBtn.click();
    await Promise.resolve();
    expect(interruptSession).toHaveBeenCalledWith("s1");
  });

  it("renders permission cards and resolves user choice", async () => {
    listPermissions.mockResolvedValue([
      { id: "perm-1", tool: "bash", detail: "ls -la", title: "Allow bash?", method: "select" },
    ]);
    const el = await mount();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    permListener?.("s1");
    await Promise.resolve();
    await el.updateComplete;

    expect(el.shadowRoot?.textContent).toContain("Allow bash?");
    expect(el.shadowRoot?.textContent).toContain("ls -la");

    const allowBtn = el.shadowRoot?.querySelector(
      ".perm-actions .btn-primary",
    ) as HTMLButtonElement;
    allowBtn.click();
    await Promise.resolve();
    expect(resolvePermission).toHaveBeenCalledWith("s1", "perm-1", "allow", "");
  });

  it("switches model and thinking level from model menu", async () => {
    const el = await mount();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    const modelBtn = el.shadowRoot?.querySelector(".model-btn") as HTMLButtonElement;
    modelBtn.click();
    await el.updateComplete;

    const gptOption = el.shadowRoot?.querySelector(
      '[data-model-value="openai/gpt-5"]',
    ) as HTMLButtonElement;
    expect(gptOption).not.toBeNull();
    gptOption.click();
    await Promise.resolve();
    expect(changeModel).toHaveBeenCalledWith("s1", "openai", "gpt-5", "medium");
  });

  it("allows typing and sending a message when session is exited to auto-resume", async () => {
    const el = await mount(makeSession({ status: "exited" }));
    const textarea = el.shadowRoot?.querySelector("textarea") as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);

    textarea.value = "Resume work";
    textarea.dispatchEvent(new Event("input"));
    await el.updateComplete;

    const sendBtn = el.shadowRoot?.querySelector(".btn-primary") as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(false);
    sendBtn.click();
    await Promise.resolve();
    expect(sendMessage).toHaveBeenCalledWith("s1", "Resume work");
  });

  it("filters chat model selector to enabledModels when configured", async () => {
    const el = await mount(makeSession({ provider: "openai", model_id: "gpt-5" }));
    el.enabledModels = ["openai/gpt-5"];
    await el.updateComplete;

    const modelBtn = el.shadowRoot?.querySelector(".model-btn") as HTMLButtonElement;
    modelBtn.click();
    await el.updateComplete;

    const options = Array.from(el.shadowRoot?.querySelectorAll(".model-opt") ?? []).map((o) =>
      o.getAttribute("data-model-value"),
    );
    expect(options).toEqual(["openai/gpt-5"]);
  });

  it("changes effort level and permission mode from dedicated composer popovers", async () => {
    const el = await mount();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;

    const effortBtn = el.shadowRoot?.querySelector(".effort-btn") as HTMLButtonElement;
    effortBtn.click();
    await el.updateComplete;
    const highOpt = el.shadowRoot?.querySelector('[data-effort-value="high"]') as HTMLButtonElement;
    expect(highOpt).not.toBeNull();
    highOpt.click();
    await Promise.resolve();
    expect(changeModel).toHaveBeenCalledWith("s1", "anthropic", "claude-sonnet-4", "high");

    const permBtn = el.shadowRoot?.querySelector(".perm-btn") as HTMLButtonElement;
    permBtn.click();
    await el.updateComplete;
    const manualOpt = el.shadowRoot?.querySelector(
      '[data-perm-value="manual"]',
    ) as HTMLButtonElement;
    expect(manualOpt).not.toBeNull();
    manualOpt.click();
    await Promise.resolve();
    expect(changePermissionMode).toHaveBeenCalledWith("s1", "manual");
  });

  it("opens slash command palette on / and supports keyboard navigation and Tab completion", async () => {
    listCommandCatalog.mockResolvedValue([
      { name: "skill:codebase-design", kind: "skill", description: "Design discipline" },
    ]);
    const el = await mount();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    const textarea = el.shadowRoot?.querySelector("textarea") as HTMLTextAreaElement;

    textarea.value = "/";
    textarea.dispatchEvent(new Event("input"));
    await el.updateComplete;

    const palette = el.shadowRoot?.querySelector(".slash-popover");
    expect(palette).not.toBeNull();
    expect(
      el.shadowRoot?.querySelector('[data-slash-name="skill:codebase-design"]'),
    ).not.toBeNull();

    // Filter to skill and Tab-complete
    textarea.value = "/skill";
    textarea.dispatchEvent(new Event("input"));
    await el.updateComplete;

    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    await el.updateComplete;
    expect(textarea.value).toBe("/skill:codebase-design ");
    expect(el.shadowRoot?.querySelector(".slash-popover")).toBeNull();
  });

  it("activates shell mode on ! prefix and calls runBash directly", async () => {
    const el = await mount();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    const textarea = el.shadowRoot?.querySelector("textarea") as HTMLTextAreaElement;

    textarea.value = "!git status";
    textarea.dispatchEvent(new Event("input"));
    await el.updateComplete;

    expect(el.shadowRoot?.querySelector(".composer-box.shell-mode")).not.toBeNull();
    expect(el.shadowRoot?.querySelector(".shell-banner")).not.toBeNull();

    const sendBtn = el.shadowRoot?.querySelector(".btn-primary") as HTMLButtonElement;
    sendBtn.click();
    await Promise.resolve();
    expect(runBash).toHaveBeenCalledWith("s1", "git status");
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("refreshes slash command skills automatically when an exited session resumes", async () => {
    listCommandCatalog.mockResolvedValue([
      { name: "skill:golang-testing", kind: "skill", description: "Go tests" },
    ]);
    const el = await mount(makeSession({ status: "exited" }));
    expect(listCommandCatalog).not.toHaveBeenCalled();

    el.status = "idle";
    await el.updateComplete;
    await Promise.resolve();
    await el.updateComplete;

    const textarea = el.shadowRoot?.querySelector("textarea") as HTMLTextAreaElement;
    textarea.value = "/";
    textarea.dispatchEvent(new Event("input"));
    await el.updateComplete;

    expect(listCommandCatalog).toHaveBeenCalledTimes(1);
    expect(el.shadowRoot?.querySelector('[data-slash-name="skill:golang-testing"]')).not.toBeNull();
  });

  it("opens find bar with Cmd+F, counts matches across messages, and closes", async () => {
    const el = await mount();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    chatListener?.("s1", {
      replace: true,
      messages: [
        { id: "u1", role: "user", text: "Find the chart" },
        { id: "a1", role: "assistant", text: "Here is the chart and another chart." },
      ],
    });
    await el.updateComplete;

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", metaKey: true }));
    await el.updateComplete;

    const bar = el.shadowRoot?.querySelector("metamong-find-bar") as
      (HTMLElement & { count: number }) | null;
    expect(bar).not.toBeNull();

    bar?.dispatchEvent(new CustomEvent("find-query", { detail: "chart" }));
    await el.updateComplete;
    expect(bar?.count).toBe(3);

    bar?.dispatchEvent(new CustomEvent("find-close"));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("metamong-find-bar")).toBeNull();
  });

  it("attaches pasted clipboard image files via saveAttachment", async () => {
    const el = await mount();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    const ta = el.shadowRoot?.querySelector("textarea") as HTMLTextAreaElement;
    const file = new File(["img"], "shot.png", { type: "image/png" });
    const pasteEv = new Event("paste", { bubbles: true, cancelable: true }) as Event & {
      clipboardData?: { files: File[] };
    };
    Object.defineProperty(pasteEv, "clipboardData", {
      value: { files: [file] },
    });

    ta.dispatchEvent(pasteEv);
    await Promise.resolve();
    await el.updateComplete;

    expect(saveAttachment).toHaveBeenCalledWith("s1", file);
    expect(el.shadowRoot?.querySelector(".att-chip")?.textContent).toContain("shot.png");
  });

  it("updates live elapsed working timer every second while status is working", async () => {
    vi.useFakeTimers();
    try {
      const el = await mount(makeSession({ status: "idle" }));
      el.status = "working";
      await el.updateComplete;
      expect(el.shadowRoot?.querySelector(".working-indicator")?.textContent).toContain("작업 중");

      vi.advanceTimersByTime(3000);
      await el.updateComplete;
      expect(el.shadowRoot?.querySelector(".working-indicator")?.textContent).toContain("3s");
    } finally {
      vi.useRealTimers();
    }
  });

  it("navigates restored session prompt history with ArrowUp and ArrowDown", async () => {
    listMessages.mockResolvedValue([
      { id: "u1", role: "user", text: "First prompt" },
      { id: "a1", role: "assistant", text: "Reply 1" },
      { id: "u2", role: "user", text: "Second prompt" },
    ]);
    const el = await mount();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    const ta = el.shadowRoot?.querySelector("textarea") as HTMLTextAreaElement;

    ta.value = "Unsent draft";
    ta.dispatchEvent(new Event("input"));
    ta.setSelectionRange(ta.value.length, ta.value.length);
    await el.updateComplete;

    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await el.updateComplete;
    expect(ta.value).toBe("Second prompt");

    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await el.updateComplete;
    expect(ta.value).toBe("First prompt");

    // Clamps at oldest entry
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await el.updateComplete;
    expect(ta.value).toBe("First prompt");

    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await el.updateComplete;
    expect(ta.value).toBe("Second prompt");

    // Restores unsent draft at bottom
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await el.updateComplete;
    expect(ta.value).toBe("Unsent draft");
  });

  it("does not override multiline caret navigation or slash command palette", async () => {
    listMessages.mockResolvedValue([{ id: "u1", role: "user", text: "Previous prompt" }]);
    const el = await mount();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    const ta = el.shadowRoot?.querySelector("textarea") as HTMLTextAreaElement;

    ta.value = "line 1\nline 2";
    ta.dispatchEvent(new Event("input"));
    ta.setSelectionRange(ta.value.length, ta.value.length);
    await el.updateComplete;

    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await el.updateComplete;
    expect(ta.value).toBe("line 1\nline 2");

    // Slash palette still takes priority over prompt history
    ta.value = "/";
    ta.dispatchEvent(new Event("input"));
    ta.setSelectionRange(1, 1);
    await el.updateComplete;

    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await el.updateComplete;
    expect(ta.value).toBe("/");
  });

  it("records newly sent prompts in session history and deduplicates consecutive repeats", async () => {
    const el = await mount();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    const ta = el.shadowRoot?.querySelector("textarea") as HTMLTextAreaElement;

    for (const text of ["Alpha", "Beta", "Beta"]) {
      ta.value = text;
      ta.dispatchEvent(new Event("input"));
      await el.updateComplete;
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
      await el.updateComplete;
    }

    ta.setSelectionRange(0, 0);
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await el.updateComplete;
    expect(ta.value).toBe("Beta");

    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await el.updateComplete;
    expect(ta.value).toBe("Alpha");
  });

  it("shows rich hover tooltip on assistant fork button and hides on pointerout", async () => {
    listMessages.mockResolvedValue([
      { id: "u1", role: "user", text: "Hello" },
      { id: "a1", role: "assistant", text: "World", streaming: false },
    ]);
    const el = await mount();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;

    const forkBtn = el.shadowRoot?.querySelector(
      ".msg-footer-assistant .msg-icon-btn:nth-child(2)",
    ) as HTMLButtonElement | null;
    expect(forkBtn).not.toBeNull();
    expect(forkBtn?.getAttribute("data-tooltip")).toContain("이 응답에서 분기합니다");

    vi.useFakeTimers();
    try {
      forkBtn?.dispatchEvent(new Event("pointerover", { bubbles: true }));
      await el.updateComplete;
      expect(el.shadowRoot?.querySelector('[role="tooltip"]')).toBeNull();

      vi.advanceTimersByTime(1000);
      await el.updateComplete;
      const tip = el.shadowRoot?.querySelector('[role="tooltip"]');
      expect(tip?.textContent).toContain("이 응답에서 분기합니다");

      forkBtn?.dispatchEvent(new Event("pointerout", { bubbles: true }));
      await el.updateComplete;
      expect(el.shadowRoot?.querySelector('[role="tooltip"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("navigates @file mention popup with ArrowDown/Enter and dismisses with Escape", async () => {
    searchSessionFiles.mockResolvedValue(["src/a.ts", "src/b.ts"]);
    const el = await mount();
    const ta = el.shadowRoot?.querySelector("textarea") as HTMLTextAreaElement;

    ta.value = "@src";
    ta.dispatchEvent(new Event("input"));
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;

    expect(el.shadowRoot?.querySelectorAll(".mention-item").length).toBe(2);

    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelectorAll(".mention-item")[1]?.classList.contains("active")).toBe(
      true,
    );

    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await el.updateComplete;
    expect(ta.value).toBe("@src/b.ts ");
    expect(el.shadowRoot?.querySelector(".mention-pop")).toBeNull();

    ta.value = "@src";
    ta.dispatchEvent(new Event("input"));
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".mention-pop")).not.toBeNull();

    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".mention-pop")).toBeNull();
  });

  it("forks directly when clicking fork icon on a uniquely matched turn", async () => {
    listMessages.mockResolvedValue([
      { id: "u1", role: "user", text: "Hello" },
      { id: "a1", role: "assistant", text: "World", streaming: false },
    ]);
    listForkMessages.mockResolvedValue([{ entryId: "e-1", text: "Hello" }]);
    forkSession.mockResolvedValue("Hello");

    const el = await mount();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;

    const forkBtn = el.shadowRoot?.querySelector(
      ".msg-footer-assistant .msg-icon-btn:nth-child(2)",
    ) as HTMLButtonElement | null;
    forkBtn?.click();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;

    expect(forkSession).toHaveBeenCalledWith("s1", "e-1");
    expect(el.shadowRoot?.querySelector(".fork-menu")).toBeNull();
  });

  it("interrupts working session with Escape or Cmd+.", async () => {
    await mount(makeSession({ status: "working" }));

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await Promise.resolve();
    expect(interruptSession).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: ".", metaKey: true }));
    await Promise.resolve();
    expect(interruptSession).toHaveBeenCalledTimes(2);
  });

  it("supports @file mentions on exited sessions, Korean queries, mid-sentence carets, and empty state", async () => {
    searchSessionFiles.mockResolvedValue(["문서/보고서.md", "src/a.ts"]);
    const el = await mount(makeSession({ status: "exited" }));
    const ta = el.shadowRoot?.querySelector("textarea") as HTMLTextAreaElement;

    // Korean filename query on exited session
    ta.value = "@보고서";
    ta.setSelectionRange(ta.value.length, ta.value.length);
    ta.dispatchEvent(new Event("input"));
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    expect(searchSessionFiles).toHaveBeenCalledWith("s1", "보고서");
    expect(el.shadowRoot?.querySelectorAll(".mention-item").length).toBe(2);

    // Mid-sentence caret insertion preserves trailing text
    searchSessionFiles.mockResolvedValue(["src/a.ts"]);
    ta.value = "Check @src please";
    ta.setSelectionRange("Check @src".length, "Check @src".length);
    ta.dispatchEvent(new Event("input"));
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;

    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await el.updateComplete;
    expect(ta.value).toBe("Check @src/a.ts  please");

    // Empty state shown when no files match, and dismissed on Escape
    searchSessionFiles.mockResolvedValue([]);
    ta.value = "@zz";
    ta.setSelectionRange(ta.value.length, ta.value.length);
    ta.dispatchEvent(new Event("input"));
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;

    expect(el.shadowRoot?.querySelector(".mention-empty")?.textContent).toBeTruthy();

    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".mention-pop")).toBeNull();
  });

  it("renders Korean spacing for step/command counts and omits body when bash output is empty", async () => {
    listMessages.mockResolvedValue([
      { id: "u1", role: "user", text: "! ls" },
      {
        id: "a1",
        role: "assistant",
        text: "",
        streaming: false,
        tools: [{ id: "t1", name: "bash", args: "ls", running: false }],
      },
    ]);
    const el = await mount();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;

    expect(el.shadowRoot?.querySelector(".work-toggle")?.textContent).toContain("1단계 완료");
    expect(el.shadowRoot?.querySelector(".work-group-head")?.textContent).toContain(
      "1개 명령 실행됨",
    );
    expect(el.shadowRoot?.querySelector(".msg-md")).toBeNull();
  });

  it("attaches card references, persists draft per session, toggles expanded composer, and inserts snippets", async () => {
    const el = await mount();
    el.attachCardRef({
      id: "rev_chart",
      title: "Revenue",
      reference: "[Card: Revenue | id=rev_chart | kind=vega-lite]",
    });
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".card-ref-chip")?.textContent).toContain("Revenue");

    // Expand composer toggle
    const expandBtn = el.shadowRoot?.querySelector<HTMLButtonElement>(".expand-btn");
    expect(expandBtn).not.toBeNull();
    expandBtn?.click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".composer-box.expanded")).not.toBeNull();

    // Insert snippet from menu
    const snippetBtn = el.shadowRoot?.querySelector<HTMLButtonElement>(".snippet-btn");
    snippetBtn?.click();
    await el.updateComplete;
    const firstSnippet = el.shadowRoot?.querySelector<HTMLButtonElement>(".snippet-opt");
    expect(firstSnippet).not.toBeNull();
    firstSnippet?.click();
    await el.updateComplete;
    expect(localStorage.getItem("metamong.chatDraft.s1")).toBeTruthy();

    // Send includes card reference and clears draft
    const sendBtn = el.shadowRoot?.querySelector<HTMLButtonElement>(".send-btn");
    sendBtn?.click();
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    expect(sendMessage).toHaveBeenCalledWith(
      "s1",
      expect.stringContaining("[Card: Revenue | id=rev_chart | kind=vega-lite]"),
    );
    expect(localStorage.getItem("metamong.chatDraft.s1")).toBeNull();
  });

  it("queues messages while working and sends them automatically when status becomes done", async () => {
    const el = await mount(makeSession({ status: "working" }));
    const ta = el.shadowRoot?.querySelector("textarea") as HTMLTextAreaElement;
    ta.value = "Follow-up task";
    ta.dispatchEvent(new Event("input"));
    await el.updateComplete;

    const queueBtn = el.shadowRoot?.querySelector<HTMLButtonElement>(".queue-btn");
    expect(queueBtn).not.toBeNull();
    queueBtn?.click();
    await el.updateComplete;
    expect(sendMessage).not.toHaveBeenCalled();
    expect(el.shadowRoot?.querySelector(".queue-bar")?.textContent).toContain("Follow-up task");

    el.status = "done";
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    expect(sendMessage).toHaveBeenCalledWith("s1", "Follow-up task");
  });

  it("triggers # snippet autocomplete and fills {{variable}} placeholders before inserting", async () => {
    const el = await mount();
    const ta = el.shadowRoot?.querySelector("textarea") as HTMLTextAreaElement;
    ta.value = "#Weekly";
    ta.selectionStart = ta.value.length;
    ta.dispatchEvent(new Event("input"));
    await el.updateComplete;

    const hashPop = el.shadowRoot?.querySelector(".hash-pop");
    expect(hashPop).not.toBeNull();
    expect(hashPop?.textContent).toContain("Weekly Status Report");

    // Select via Enter -> opens variable fill card
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await el.updateComplete;

    const varCard = el.shadowRoot?.querySelector<HTMLFormElement>(".snippet-var-card");
    expect(varCard).not.toBeNull();
    const inputs = varCard?.querySelectorAll<HTMLInputElement>("input") ?? [];
    expect(inputs.length).toBe(2);
    inputs[0].value = "Core";
    inputs[0].dispatchEvent(new Event("input"));
    inputs[1].value = "W48";
    inputs[1].dispatchEvent(new Event("input"));
    await el.updateComplete;

    varCard?.dispatchEvent(new Event("submit", { cancelable: true }));
    await el.updateComplete;

    expect(ta.value).toContain("Core");
    expect(ta.value).toContain("W48");
    expect(ta.value).not.toContain("{{team}}");
  });

  it("bookmarks messages into an outline bar and supports reordering/editing queued messages", async () => {
    listMessages.mockResolvedValue([
      { id: "m1", role: "user", text: "First question" },
      { id: "m2", role: "assistant", text: "Important conclusion" },
    ]);
    const el = await mount(makeSession({ status: "working" }));
    await el.updateComplete;

    const bookmarkBtns = el.shadowRoot?.querySelectorAll<HTMLButtonElement>(".bookmark-btn") ?? [];
    expect(bookmarkBtns.length).toBeGreaterThanOrEqual(2);
    bookmarkBtns[1].click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".bookmark-bar")?.textContent).toContain(
      "Important conclusion",
    );

    // Queue two messages, reorder them, and edit the first back into the draft
    const ta = el.shadowRoot?.querySelector("textarea") as HTMLTextAreaElement;
    const queueBtn = () => el.shadowRoot?.querySelector<HTMLButtonElement>(".queue-btn");
    ta.value = "First queued";
    ta.dispatchEvent(new Event("input"));
    await el.updateComplete;
    queueBtn()?.click();
    await el.updateComplete;

    ta.value = "Second queued";
    ta.dispatchEvent(new Event("input"));
    await el.updateComplete;
    queueBtn()?.click();
    await el.updateComplete;

    const moveUpBtn = el.shadowRoot?.querySelector<HTMLButtonElement>(
      '.queue-chip button[title="위로 이동"], .queue-chip button[title="Move up"]',
    );
    moveUpBtn?.click();
    await el.updateComplete;
    const texts = Array.from(el.shadowRoot?.querySelectorAll(".queue-text") ?? []).map(
      (n) => n.textContent,
    );
    expect(texts).toEqual(["Second queued", "First queued"]);

    // Edit queued message pulls it back into draft
    const editBtn = el.shadowRoot?.querySelector<HTMLButtonElement>(
      '.queue-chip button[aria-label="대기 메시지 편집"], .queue-chip button[aria-label="Edit queued message"]',
    );
    expect(editBtn).not.toBeNull();
    editBtn?.click();
    await el.updateComplete;
    expect(ta.value).toBe("Second queued");

    // Promote remaining queued message to steer immediately
    const steerBtn = el.shadowRoot?.querySelector<HTMLButtonElement>(
      '.queue-chip button[aria-label="대기 메시지 즉시 끼워 넣기"], .queue-chip button[aria-label="Promote queued message to steer"]',
    );
    expect(steerBtn).not.toBeNull();
    steerBtn?.click();
    await el.updateComplete;
    expect(steerSession).toHaveBeenCalledWith("s1", "First queued");

    // Closing find bar must NOT clear bookmarks (regression test)
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", metaKey: true }));
    await el.updateComplete;
    const findBar = el.shadowRoot?.querySelector("metamong-find-bar");
    findBar?.dispatchEvent(new CustomEvent("find-close"));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".bookmark-bar")?.textContent).toContain(
      "Important conclusion",
    );

    // Pressing Escape on # snippet menu while working must NOT interrupt session
    interruptSession.mockClear();
    ta.value = "#Weekly";
    ta.selectionStart = ta.value.length;
    ta.dispatchEvent(new Event("input"));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".hash-pop")).not.toBeNull();
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".hash-pop")).toBeNull();
    expect(interruptSession).not.toHaveBeenCalled();

    // Selecting text in messages shows selection action bar and quotes into draft
    const selSpy = vi
      .spyOn(window, "getSelection")
      .mockReturnValue({ toString: () => "Important conclusion" } as Selection);
    try {
      const msgPane = el.shadowRoot?.querySelector(".messages");
      msgPane?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      await el.updateComplete;
      const selBar = el.shadowRoot?.querySelector(".selection-bar");
      expect(selBar).not.toBeNull();
      const quoteBtn = selBar?.querySelectorAll("button")[0];
      quoteBtn?.click();
      await el.updateComplete;
      expect(ta.value).toContain("> Important conclusion");
    } finally {
      selSpy.mockRestore();
    }
  });
});
