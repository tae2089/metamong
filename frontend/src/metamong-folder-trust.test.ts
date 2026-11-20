import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  calls: 0,
  trust: (() => Promise.resolve()) as () => Promise<void>,
}));

vi.mock("./wails", () => ({
  trustWorkFolder: () => {
    fake.calls++;
    return fake.trust();
  },
}));

import "./metamong-folder-trust";
import type { MetamongFolderTrust } from "./metamong-folder-trust";

async function mount(): Promise<MetamongFolderTrust> {
  const el = document.createElement("metamong-folder-trust");
  document.body.append(el);
  await el.updateComplete;
  return el;
}

function trustButton(el: MetamongFolderTrust): HTMLButtonElement {
  const b = [...(el.shadowRoot?.querySelectorAll("button") ?? [])].find(
    (x) => x.textContent?.trim() === "신뢰",
  );
  if (!b) throw new Error("no trust button");
  return b;
}

describe("metamong-folder-trust", () => {
  beforeEach(() => {
    fake.calls = 0;
    fake.trust = () => Promise.resolve();
  });
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("names the work folder and what Claude can do in it", async () => {
    const el = await mount();
    const text = el.shadowRoot?.textContent ?? "";
    expect(text).toContain("~/.metamong");
    expect(text).toContain("Claude가 이 폴더의 파일을 읽고 고치며 명령을 실행할 수 있습니다.");
  });

  it("records the trust and reports done", async () => {
    const el = await mount();
    const done = vi.fn();
    el.addEventListener("folder-trust-done", done);

    trustButton(el).click();

    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(fake.calls).toBe(1);
  });

  it("shows the error and stays open when the trust cannot be recorded", async () => {
    fake.trust = () =>
      Promise.reject(new Error("bad config", { cause: { code: "claude_config_invalid" } }));
    const el = await mount();
    const done = vi.fn();
    el.addEventListener("folder-trust-done", done);

    trustButton(el).click();

    await vi.waitFor(() =>
      expect(el.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain(
        "Claude 설정 파일을 읽을 수 없습니다.",
      ),
    );
    expect(done).not.toHaveBeenCalled();
    expect(trustButton(el).disabled).toBe(false);
  });
});
