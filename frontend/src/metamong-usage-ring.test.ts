import { afterEach, describe, expect, it } from "vitest";
import "./metamong-usage-ring";
import type { MetamongUsageRing } from "./metamong-usage-ring";

async function mount(props: Partial<MetamongUsageRing> = {}) {
  const el = document.createElement("metamong-usage-ring");
  Object.assign(el, props);
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const ring = (el: MetamongUsageRing) =>
  el.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="컨텍스트 사용량"]');
const panel = (el: MetamongUsageRing) =>
  el.shadowRoot?.querySelector<HTMLElement>('[role="group"][aria-label="Claude 사용량"]');

async function open(el: MetamongUsageRing) {
  ring(el)?.click();
  await el.updateComplete;
  const found = panel(el);
  if (!found) throw new Error("usage panel did not open");
  return found;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("metamong-usage-ring", () => {
  it("shows nothing before Claude reports usage", async () => {
    const el = await mount();

    expect(ring(el)).toBeNull();
  });

  it("fills the ring by the context used and names it on hover", async () => {
    const el = await mount({
      usage: { context_window: { context_window_size: 200000, used_percentage: 25 } },
    });

    expect(ring(el)?.title).toContain("컨텍스트 25%");
  });

  it("lists context, account usage and the last request input when opened", async () => {
    const el = await mount({
      usage: {
        context_window: { context_window_size: 200000, used_percentage: 0 },
        rate_limits: { five_hour: { used_percentage: 21, resets_at: 1780000000 } },
      },
      contextTokens: 90,
    });

    const text = (await open(el)).textContent ?? "";

    expect(ring(el)?.getAttribute("aria-expanded")).toBe("true");
    expect(text).toContain("컨텍스트 0%");
    expect(text).toContain("5시간 사용량 21%");
    expect(text).toContain(new Date(1780000000 * 1000).toLocaleString());
    expect(text).not.toContain("7일 사용량");
    expect(text).toContain("최근 요청 입력 · 90 토큰");
  });

  it("asks for context details only when allowed", async () => {
    const el = await mount({ contextTokens: 90 });
    let asked = 0;
    el.addEventListener("open-context", () => asked++);
    const details = () =>
      [...((panel(el) ?? el).querySelectorAll("button") ?? [])].find(
        (button) => button.textContent?.trim() === "컨텍스트 상세",
      );

    await open(el);
    expect(details()?.disabled).toBe(true);

    el.canOpenDetails = true;
    await el.updateComplete;
    details()?.click();
    await el.updateComplete;

    expect(asked).toBe(1);
    expect(panel(el)).toBeNull();
  });

  it("comes back closed after Claude's usage is cleared", async () => {
    const el = await mount({ contextTokens: 90 });
    await open(el);

    el.contextTokens = 0;
    await el.updateComplete;
    el.contextTokens = 90;
    await el.updateComplete;

    expect(ring(el)?.title).toBe("컨텍스트 사용량");
    expect(panel(el)).toBeNull();
  });

  it("closes on Escape and on a click outside it", async () => {
    const el = await mount({ contextTokens: 90 });

    await open(el);
    ring(el)?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
    );
    await el.updateComplete;
    expect(panel(el)).toBeNull();

    await open(el);
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
    await el.updateComplete;
    expect(panel(el)).toBeNull();
  });
});
