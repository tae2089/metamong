import { afterEach, describe, expect, it } from "vitest";
import { displayChangeEvent, type ChatDisplay } from "../chat/chat-display";
import "./metamong-display-menu";
import type { MetamongDisplayMenu } from "./metamong-display-menu";

async function mount() {
  const el = document.createElement("metamong-display-menu");
  document.body.append(el);
  await el.updateComplete;
  return el;
}

function toggle(el: MetamongDisplayMenu) {
  const button = el.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="표시 설정"]');
  if (!button) throw new Error("no display settings button");
  return button;
}

function radio(el: MetamongDisplayMenu, label: string) {
  const found = [...(el.shadowRoot?.querySelectorAll("label") ?? [])].find(
    (item) => item.textContent?.trim() === label,
  );
  const input = found?.querySelector<HTMLInputElement>('input[type="radio"]');
  if (!input) throw new Error(`no ${label} choice`);
  return input;
}

const menu = (el: MetamongDisplayMenu) =>
  el.shadowRoot?.querySelector('[role="group"][aria-label="표시 설정"]');

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
});

describe("metamong-display-menu", () => {
  it("opens from the gear with the current choices", async () => {
    localStorage.setItem(
      "metamong.chat-display",
      JSON.stringify({ fontSize: "large", width: "narrow" }),
    );
    const el = await mount();
    expect(menu(el)).toBeNull();

    toggle(el).click();
    await el.updateComplete;

    expect(toggle(el).getAttribute("aria-expanded")).toBe("true");
    expect(menu(el)).not.toBeNull();
    expect(radio(el, "크게").checked).toBe(true);
    expect(radio(el, "좁게").checked).toBe(true);
  });

  it("applies a choice to every open chat and keeps it", async () => {
    const el = await mount();
    const seen: ChatDisplay[] = [];
    const listener = (event: Event) => seen.push((event as CustomEvent<ChatDisplay>).detail);
    window.addEventListener(displayChangeEvent, listener);
    try {
      toggle(el).click();
      await el.updateComplete;
      const wide = radio(el, "넓게");
      wide.checked = true;
      wide.dispatchEvent(new Event("change", { bubbles: true }));
      await el.updateComplete;
    } finally {
      window.removeEventListener(displayChangeEvent, listener);
    }

    expect(seen).toEqual([{ fontSize: "normal", width: "wide" }]);
    expect(JSON.parse(localStorage.getItem("metamong.chat-display") ?? "null")).toEqual({
      fontSize: "normal",
      width: "wide",
    });
    expect(radio(el, "넓게").checked).toBe(true);
  });

  it("closes on Escape and gives focus back to the gear", async () => {
    const el = await mount();
    toggle(el).click();
    await el.updateComplete;

    radio(el, "보통").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
    );
    await el.updateComplete;

    expect(menu(el)).toBeNull();
    expect(el.shadowRoot?.activeElement).toBe(toggle(el));
  });

  it("closes on Escape while the gear has focus", async () => {
    const el = await mount();
    toggle(el).click();
    await el.updateComplete;

    toggle(el).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
    );
    await el.updateComplete;

    expect(menu(el)).toBeNull();
  });

  it("follows a choice made elsewhere while open", async () => {
    const el = await mount();
    toggle(el).click();
    await el.updateComplete;

    window.dispatchEvent(
      new CustomEvent(displayChangeEvent, { detail: { fontSize: "small", width: "wide" } }),
    );
    await el.updateComplete;

    expect(radio(el, "작게").checked).toBe(true);
    expect(radio(el, "넓게").checked).toBe(true);
  });

  it("closes on a click outside it", async () => {
    const el = await mount();
    toggle(el).click();
    await el.updateComplete;

    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
    await el.updateComplete;

    expect(menu(el)).toBeNull();
  });
});
