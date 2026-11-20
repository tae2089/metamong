import { afterEach, describe, expect, it } from "vitest";
import "./metamong-find-bar";
import type { MetamongFindBar } from "./metamong-find-bar";

async function mount(props: Partial<Pick<MetamongFindBar, "query" | "count" | "index">> = {}) {
  const el = document.createElement("metamong-find-bar");
  Object.assign(el, props);
  document.body.append(el);
  await el.updateComplete;
  const steps: number[] = [];
  el.addEventListener("find-step", (event) => steps.push((event as CustomEvent<number>).detail));
  return { el, steps };
}

function part<T extends Element>(el: MetamongFindBar, selector: string): T {
  const found = el.shadowRoot?.querySelector<T>(selector);
  if (!found) throw new Error(`missing ${selector}`);
  return found;
}

function enter(el: MetamongFindBar, init: KeyboardEventInit) {
  part(el, "input").dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true, ...init }),
  );
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("metamong-find-bar", () => {
  it("steps forward on Enter and back on Shift+Enter", async () => {
    const { el, steps } = await mount({ query: "a", count: 3, index: 0 });

    enter(el, {});
    enter(el, { shiftKey: true });

    expect(steps).toEqual([1, -1]);
  });

  it("ignores Enter that commits an input method composition", async () => {
    const { el, steps } = await mount({ query: "사", count: 3, index: 0 });

    enter(el, { isComposing: true });

    expect(steps).toEqual([]);
  });

  it("disables the step buttons when nothing matches", async () => {
    const { el } = await mount({ query: "x", count: 0 });

    const buttons = [...(el.shadowRoot?.querySelectorAll<HTMLButtonElement>("button") ?? [])];

    expect(buttons.slice(0, 2).map((button) => button.disabled)).toEqual([true, true]);
  });

  it("shows the count alone while the current position is unknown", async () => {
    const { el } = await mount({ query: "a", count: 1000, index: -1 });

    expect(part(el, "[role=status]").textContent).toBe("1000+");
  });
});
