import { afterEach, describe, expect, it, vi } from "vitest";
import "./metamong-shortcuts-modal";

describe("metamong-shortcuts-modal", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("renders keyboard shortcut groups and emits close", async () => {
    const closed = vi.fn();
    const el = document.createElement("metamong-shortcuts-modal");
    el.addEventListener("close", closed);
    document.body.append(el);
    await (el as unknown as { updateComplete: Promise<boolean> }).updateComplete;

    expect(el.shadowRoot?.querySelectorAll("kbd").length ?? 0).toBeGreaterThanOrEqual(8);
    el.shadowRoot?.querySelector<HTMLButtonElement>(".close-btn")?.click();
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
