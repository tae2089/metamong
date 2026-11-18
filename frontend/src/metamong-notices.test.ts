import { afterEach, describe, expect, it, vi } from "vitest";
import "./metamong-notices";
import type { MetamongNotices } from "./metamong-notices";
import type { Notice } from "./notices";

function notice(id: string, sessionId = "s1"): Notice {
  return {
    id,
    sessionId,
    sessionTitle: "새 세션",
    text: "세션이 종료되었습니다",
    lines: [],
  };
}

async function mount(notices: Notice[] = [], sessionIds = ["s1"]): Promise<MetamongNotices> {
  const el = document.createElement("metamong-notices");
  el.notices = notices;
  el.sessionIds = sessionIds;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

async function set(el: MetamongNotices, notices: Notice[]) {
  el.notices = notices;
  await el.updateComplete;
}

function root(el: MetamongNotices): ShadowRoot {
  if (!el.shadowRoot) throw new Error("no shadow root");
  return el.shadowRoot;
}

function bell(el: MetamongNotices): HTMLButtonElement {
  const b = root(el).querySelector<HTMLButtonElement>('button[aria-label="알림"]');
  if (!b) throw new Error("no bell");
  return b;
}

function list(el: MetamongNotices): HTMLElement | null {
  return root(el).querySelector('[role="dialog"][aria-label="알림 목록"]');
}

function toasts(el: MetamongNotices): Element[] {
  return [...root(el).querySelectorAll(".toast")];
}

function buttonIn(scope: ParentNode, label: string): HTMLButtonElement {
  const b = [...scope.querySelectorAll("button")].find(
    (x) => x.textContent?.trim() === label || x.getAttribute("aria-label") === label,
  );
  if (!b) throw new Error(`no button "${label}"`);
  return b;
}

async function openList(el: MetamongNotices): Promise<HTMLElement> {
  bell(el).click();
  await el.updateComplete;
  const l = list(el);
  if (!l) throw new Error("list did not open");
  return l;
}

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("metamong-notices", () => {
  it("shows how many notices wait on the bell", async () => {
    const el = await mount([notice("a"), notice("b")]);

    expect(bell(el).textContent).toContain("2");
  });

  it("shows no count when nothing waits", async () => {
    const el = await mount([]);

    expect(bell(el).textContent?.trim()).toBe("");
  });

  it("opens and closes the list from the bell", async () => {
    const el = await mount([notice("a")]);

    await openList(el);
    expect(bell(el).getAttribute("aria-expanded")).toBe("true");
    bell(el).click();
    await el.updateComplete;

    expect(list(el)).toBeNull();
  });

  it("closes the list on Escape", async () => {
    const el = await mount([notice("a")]);
    await openList(el);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await el.updateComplete;

    expect(list(el)).toBeNull();
  });

  it("closes the list on a press outside it", async () => {
    const el = await mount([notice("a")]);
    await openList(el);

    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, composed: true }));
    await el.updateComplete;

    expect(list(el)).toBeNull();
  });

  it("keeps the list open on a press inside it", async () => {
    const el = await mount([notice("a")]);
    const l = await openList(el);

    l.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, composed: true }));
    await el.updateComplete;

    expect(list(el)).not.toBeNull();
  });

  it("lists each notice with its session title, text and lines", async () => {
    const el = await mount([{ ...notice("a"), lines: [".mcp.json"] }]);

    const l = await openList(el);

    expect(l.textContent).toContain("새 세션");
    expect(l.textContent).toContain("세션이 종료되었습니다");
    expect(l.textContent).toContain(".mcp.json");
  });

  it("asks to confirm one notice", async () => {
    const el = await mount([notice("a")]);
    const asked: string[] = [];
    el.addEventListener("notice-confirm", (e) => asked.push((e as CustomEvent<string>).detail));
    const l = await openList(el);

    buttonIn(l, "확인").click();

    expect(asked).toEqual(["a"]);
  });

  it("asks to confirm every notice", async () => {
    const el = await mount([notice("a"), notice("b")]);
    let asked = 0;
    el.addEventListener("notice-confirm-all", () => asked++);
    const l = await openList(el);

    buttonIn(l, "모두 확인").click();

    expect(asked).toBe(1);
  });

  it("asks to go to the session of a notice and closes the list", async () => {
    const el = await mount([notice("a", "s1")]);
    const asked: string[] = [];
    el.addEventListener("notice-open", (e) => asked.push((e as CustomEvent<string>).detail));
    const l = await openList(el);

    buttonIn(l, "세션으로 이동").click();
    await el.updateComplete;

    expect(asked).toEqual(["s1"]);
    expect(list(el)).toBeNull();
  });

  it("offers no way to a session that is gone", async () => {
    const el = await mount([notice("a", "gone")], ["s1"]);

    const l = await openList(el);

    expect(() => buttonIn(l, "세션으로 이동")).toThrow();
  });

  it("says so when the list is empty", async () => {
    const el = await mount([]);

    const l = await openList(el);

    expect(l.textContent).toContain("알림이 없습니다");
  });

  it("shows no toast for notices it starts with", async () => {
    const el = await mount([notice("a")]);

    expect(toasts(el)).toHaveLength(0);
  });

  it("shows a new notice as a toast for 6 seconds", async () => {
    vi.useFakeTimers();
    const el = await mount([]);

    await set(el, [notice("a")]);
    expect(toasts(el)).toHaveLength(1);
    expect(toasts(el)[0]?.textContent).toContain("세션이 종료되었습니다");

    vi.advanceTimersByTime(6000);
    await el.updateComplete;
    expect(toasts(el)).toHaveLength(0);
    expect(bell(el).textContent).toContain("1");
  });

  it("hides a toast on its close button and keeps the notice", async () => {
    const el = await mount([]);
    await set(el, [notice("a")]);
    let confirmed = 0;
    el.addEventListener("notice-confirm", () => confirmed++);

    const toast = toasts(el)[0];
    if (!toast) throw new Error("no toast");
    buttonIn(toast, "알림 숨기기").click();
    await el.updateComplete;

    expect(toasts(el)).toHaveLength(0);
    expect(confirmed).toBe(0);
  });

  it("drops the toast of a notice that was confirmed", async () => {
    const el = await mount([]);
    await set(el, [notice("a")]);

    await set(el, []);

    expect(toasts(el)).toHaveLength(0);
  });

  it("asks to go to the session from a toast", async () => {
    const el = await mount([]);
    await set(el, [notice("a", "s1")]);
    const asked: string[] = [];
    el.addEventListener("notice-open", (e) => asked.push((e as CustomEvent<string>).detail));

    const toast = toasts(el)[0];
    if (!toast) throw new Error("no toast");
    buttonIn(toast, "세션으로 이동").click();

    expect(asked).toEqual(["s1"]);
  });
});
