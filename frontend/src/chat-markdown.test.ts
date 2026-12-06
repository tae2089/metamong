import { render } from "lit";
import { describe, expect, it, vi } from "vitest";
import { renderMarkdown } from "./chat-markdown";

describe("chat-markdown", () => {
  it("renders headings, lists, inline formatting, and code blocks with copy button", () => {
    const onCopyCode = vi.fn();
    const container = document.createElement("div");
    const md = [
      "## Summary",
      "",
      "Use **bold** and `render_ui` with [docs](https://example.com).",
      "",
      "- First item",
      "- Second item",
      "",
      "```ts",
      "const x = 42;",
      "```",
    ].join("\n");

    render(renderMarkdown(md, "m1", { onCopyCode }), container);

    expect(container.querySelector("h2")?.textContent).toBe("Summary");
    expect(container.querySelector("strong")?.textContent).toBe("bold");
    expect(container.querySelector("code.inline-code")?.textContent).toBe("render_ui");
    expect(container.querySelectorAll("ul li").length).toBe(2);
    expect(container.querySelector(".md-code-lang")?.textContent).toBe("ts");

    const copyBtn = container.querySelector(".md-copy-btn") as HTMLButtonElement;
    copyBtn.click();
    expect(onCopyCode).toHaveBeenCalledWith("m1-code-1", "const x = 42;");
  });

  it("blocks javascript: URLs and renders them as plain text", () => {
    const container = document.createElement("div");
    render(renderMarkdown("Click [bad](javascript:alert(1)) now", "m2"), container);
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toContain("[bad](javascript:alert(1))");
  });
});
