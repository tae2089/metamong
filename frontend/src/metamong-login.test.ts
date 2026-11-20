import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoginChange } from "./wails";

const fake = vi.hoisted(() => ({
  listeners: new Set<(c: LoginChange) => void>(),
  start: (() => Promise.resolve()) as () => Promise<void>,
  submit: (() => Promise.resolve()) as (code: string) => Promise<void>,
  calls: [] as string[],
  opened: [] as string[],
}));

vi.mock("./wails", () => ({
  onLoginChanged: (cb: (c: LoginChange) => void) => {
    fake.listeners.add(cb);
    return () => fake.listeners.delete(cb);
  },
  startLogin: () => {
    fake.calls.push("start");
    return fake.start();
  },
  submitLoginCode: (code: string) => {
    fake.calls.push(`code ${code}`);
    return fake.submit(code);
  },
  cancelLogin: () => {
    fake.calls.push("cancel");
    return Promise.resolve();
  },
  openURL: (url: string) => {
    fake.opened.push(url);
    return Promise.resolve();
  },
}));

import "./metamong-login";
import type { MetamongLogin } from "./metamong-login";

function change(state: LoginChange["state"], url = "") {
  fake.listeners.forEach((cb) => cb({ state, url }));
}

async function mount(): Promise<MetamongLogin> {
  const el = document.createElement("metamong-login");
  document.body.append(el);
  await el.updateComplete;
  return el;
}

function button(el: MetamongLogin, label: string): HTMLButtonElement {
  const b = [...(el.shadowRoot?.querySelectorAll("button") ?? [])].find(
    (x) => x.textContent?.trim() === label || x.getAttribute("aria-label") === label,
  );
  if (!b) throw new Error(`no button "${label}"`);
  return b;
}

function text(el: MetamongLogin): string {
  return el.shadowRoot?.textContent?.replace(/\s+/g, " ") ?? "";
}

describe("metamong-login", () => {
  beforeEach(() => {
    fake.listeners.clear();
    fake.start = () => Promise.resolve();
    fake.submit = () => Promise.resolve();
    fake.calls = [];
    fake.opened = [];
  });
  afterEach(() => document.body.replaceChildren());

  it("starts the Claude login from its button", async () => {
    const el = await mount();

    button(el, "Claude에 로그인").click();

    expect(fake.calls).toEqual(["start"]);
  });

  it("asks to finish in the browser and offers the login page Claude printed", async () => {
    const el = await mount();
    change("waiting");
    change("waiting", "https://claude.com/cai/oauth/authorize?state=x");
    await el.updateComplete;

    expect(text(el)).toContain("브라우저에서 로그인을 마쳐 주세요");
    button(el, "로그인 페이지 열기").click();
    expect(fake.opened).toEqual(["https://claude.com/cai/oauth/authorize?state=x"]);
  });

  it("offers no login page link before Claude prints one", async () => {
    const el = await mount();
    change("waiting");
    await el.updateComplete;

    expect(() => button(el, "로그인 페이지 열기")).toThrow();
  });

  it("passes a pasted code to the login without its surrounding spaces", async () => {
    const el = await mount();
    change("waiting", "https://claude.com/x");
    await el.updateComplete;
    const input = el.shadowRoot?.querySelector<HTMLInputElement>('input[aria-label="로그인 코드"]');
    if (!input) throw new Error("no code input");

    input.value = "  abc#def \n";
    input.dispatchEvent(new Event("input"));
    button(el, "코드 보내기").click();

    await vi.waitFor(() => expect(fake.calls).toEqual(["code abc#def"]));
  });

  it("shows why a code was refused", async () => {
    fake.submit = () =>
      Promise.reject(new Error("invalid login code", { cause: { code: "invalid_login_code" } }));
    const el = await mount();
    change("waiting");
    await el.updateComplete;
    const input = el.shadowRoot?.querySelector<HTMLInputElement>('input[aria-label="로그인 코드"]');
    if (!input) throw new Error("no code input");
    input.value = "x";
    input.dispatchEvent(new Event("input"));

    button(el, "코드 보내기").click();

    await vi.waitFor(() => expect(text(el)).toContain("로그인 코드가 올바르지 않습니다"));
  });

  it("cancels a running login", async () => {
    const el = await mount();
    change("waiting");
    await el.updateComplete;

    button(el, "취소").click();

    expect(fake.calls).toEqual(["cancel"]);
  });

  it("returns to the login button after a cancel", async () => {
    const el = await mount();
    change("waiting");
    change("cancelled");
    await el.updateComplete;

    expect(() => button(el, "Claude에 로그인")).not.toThrow();
  });

  it("offers a retry after a failed login", async () => {
    const el = await mount();
    change("waiting");
    change("failed");
    await el.updateComplete;

    expect(text(el)).toContain("로그인을 마치지 못했습니다");
    button(el, "다시 시도").click();
    expect(fake.calls).toEqual(["start"]);
  });

  it("shows why the login could not start", async () => {
    fake.start = () =>
      Promise.reject(new Error("not found", { cause: { code: "agent_not_found" } }));
    const el = await mount();

    button(el, "Claude에 로그인").click();

    await vi.waitFor(() => expect(text(el)).toContain("Claude Code를 찾을 수 없습니다"));
  });

  it("tells the app when the login is done", async () => {
    await mount();
    const done = vi.fn();
    document.body.addEventListener("login-done", done);
    change("waiting");
    change("done");

    expect(done).toHaveBeenCalledOnce();
    document.body.removeEventListener("login-done", done);
  });

  it("stops listening once removed", async () => {
    const el = await mount();
    el.remove();

    expect(fake.listeners.size).toBe(0);
  });
});
