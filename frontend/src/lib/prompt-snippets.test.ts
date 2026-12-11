import { beforeEach, describe, expect, it } from "vitest";
import {
  addPromptSnippet,
  applySnippetVariables,
  deletePromptSnippet,
  extractSnippetVariables,
  listPromptSnippets,
} from "./prompt-snippets";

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

  it("extracts and replaces {{variable}} placeholders", () => {
    const text = "Compare {{service}} metrics for {{period}} ({{service}} summary).";
    expect(extractSnippetVariables(text)).toEqual(["service", "period"]);
    expect(applySnippetVariables(text, { service: "Payments", period: "Q4" })).toBe(
      "Compare Payments metrics for Q4 (Payments summary).",
    );
    expect(applySnippetVariables(text, { service: "Payments" })).toBe(
      "Compare Payments metrics for {{period}} (Payments summary).",
    );
  });
});
