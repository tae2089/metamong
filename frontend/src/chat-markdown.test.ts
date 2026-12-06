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

  it("renders markdown tables with alignment and inline formatting", () => {
    const container = document.createElement("div");
    const md = [
      "| Feature | Status | Score |",
      "| --- | :---: | ---: |",
      "| `table` | **Done** | 100 |",
    ].join("\n");

    render(renderMarkdown(md, "m3"), container);

    const headers = Array.from(container.querySelectorAll("table th")).map((th) =>
      th.textContent?.trim(),
    );
    expect(headers).toEqual(["Feature", "Status", "Score"]);
    expect(container.querySelector("table td code.inline-code")?.textContent).toBe("table");
    expect(container.querySelector("table td strong")?.textContent).toBe("Done");
  });

  it("renders indented fenced code blocks and strips fence indent", () => {
    const onCopyCode = vi.fn();
    const container = document.createElement("div");
    const md = [
      "- Example:",
      "   ```go",
      "   func main() {",
      '       println("hi")',
      "   }",
      "   ```",
    ].join("\n");

    render(renderMarkdown(md, "m4", { onCopyCode }), container);

    expect(container.querySelector(".md-code-lang")?.textContent).toBe("go");
    const copyBtn = container.querySelector(".md-copy-btn") as HTMLButtonElement;
    copyBtn.click();
    expect(onCopyCode).toHaveBeenCalledWith("m4-code-1", 'func main() {\n    println("hi")\n}');
  });

  it("extracts language from fence info string with extra metadata", () => {
    const container = document.createElement("div");
    const md = ['```go title="pipeline.go"', "type Filter func(string) string", "```"].join("\n");

    render(renderMarkdown(md, "m5"), container);

    expect(container.querySelector(".md-code-lang")?.textContent).toBe("go");
    expect(container.querySelector(".md-pre code")?.textContent).toContain(
      "type Filter func(string) string",
    );
  });

  it("supports 4-backtick fences and tilde fences without premature closing", () => {
    const container = document.createElement("div");
    const md = [
      "````markdown",
      "```ts",
      "const a = 1;",
      "```",
      "````",
      "",
      "~~~ts",
      "const b = 2;",
      "~~~",
    ].join("\n");

    render(renderMarkdown(md, "m6"), container);

    const langs = Array.from(container.querySelectorAll(".md-code-lang")).map(
      (el) => el.textContent,
    );
    expect(langs).toEqual(["markdown", "ts"]);
    const codes = Array.from(container.querySelectorAll(".md-pre code")).map(
      (el) => el.textContent,
    );
    expect(codes[0]).toContain("```ts");
    expect(codes[1]).toBe("const b = 2;");
  });

  it("does not treat inline triple backticks on one line as a code block", () => {
    const container = document.createElement("div");
    render(renderMarkdown("Use ```foo``` inline", "m7"), container);

    expect(container.querySelector(".md-code-block")).toBeNull();
  });

  it("renders tables with single-dash GFM separator", () => {
    const container = document.createElement("div");
    const md = ["| A | B |", "| - | - |", "| 1 | 2 |"].join("\n");

    render(renderMarkdown(md, "m8"), container);

    expect(container.querySelectorAll("table th").length).toBe(2);
    expect(container.querySelectorAll("table tbody tr").length).toBe(1);
  });
});
