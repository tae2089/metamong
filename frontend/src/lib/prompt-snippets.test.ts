import { beforeEach, describe, expect, it } from "vitest";
import { addPromptSnippet, deletePromptSnippet, listPromptSnippets } from "./prompt-snippets";

describe("prompt-snippets", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("includes built-in dashboard prompt snippets by default", () => {
    const items = listPromptSnippets();
    expect(items.length).toBeGreaterThanOrEqual(3);
    expect(items.every((s) => s.builtIn)).toBe(true);
  });

  it("adds and deletes custom snippets persisted in localStorage", () => {
    const added = addPromptSnippet(
      "Daily Standup",
      "Summarize yesterday, today, blockers as a kanban card.",
    );
    expect(added.builtIn).toBe(false);
    expect(listPromptSnippets().some((s) => s.id === added.id)).toBe(true);

    deletePromptSnippet(added.id);
    expect(listPromptSnippets().some((s) => s.id === added.id)).toBe(false);
  });
});
