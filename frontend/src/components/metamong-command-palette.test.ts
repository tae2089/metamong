import { afterEach, describe, expect, it, vi } from "vitest";
import "./metamong-command-palette";
import type { MetamongCommandPalette } from "./metamong-command-palette";

describe("metamong-command-palette", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("filters commands and executes the active item on Enter", async () => {
    const runA = vi.fn();
    const runB = vi.fn();
    const closed = vi.fn();

    const el = document.createElement("metamong-command-palette") as MetamongCommandPalette;
    el.commands = [
      { id: "new", label: "New session", category: "Session", shortcut: "⌘N", run: runA },
      { id: "theme", label: "Switch theme", category: "Appearance", run: runB },
    ];
    el.addEventListener("close", closed);
    document.body.append(el);
    await el.updateComplete;

    const input = el.shadowRoot?.querySelector<HTMLInputElement>(".palette-input");
    expect(input).not.toBeNull();
    if (!input) return;
    input.value = "theme";
    input.dispatchEvent(new Event("input"));
    await el.updateComplete;

    expect(el.shadowRoot?.querySelectorAll(".item")).toHaveLength(1);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(runB).toHaveBeenCalledTimes(1);
    expect(runA).not.toHaveBeenCalled();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("matches Korean choseong queries", async () => {
    const run = vi.fn();
    const el = document.createElement("metamong-command-palette") as MetamongCommandPalette;
    el.commands = [
      { id: "dash", label: "대시보드 집중 모드", category: "보기", run },
      { id: "new", label: "새 세션", category: "세션", run: vi.fn() },
    ];
    document.body.append(el);
    await el.updateComplete;

    const input = el.shadowRoot?.querySelector<HTMLInputElement>(".palette-input");
    expect(input).not.toBeNull();
    if (!input) return;
    input.value = "ㄷㅅㅂㄷ";
    input.dispatchEvent(new Event("input"));
    await el.updateComplete;

    expect(el.shadowRoot?.querySelectorAll(".item")).toHaveLength(1);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(run).toHaveBeenCalledTimes(1);
  });
});
