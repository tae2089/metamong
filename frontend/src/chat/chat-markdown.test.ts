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

  it("renders hr, h4-h6, strikethrough, and task lists", () => {
    const container = document.createElement("div");
    const md = [
      "#### Detail",
      "###### Note",
      "",
      "---",
      "",
      "This is ~~old~~ text.",
      "",
      "- [x] Done",
      "- [ ] Todo",
    ].join("\n");

    render(renderMarkdown(md, "m9"), container);

    expect(container.querySelector("h4.md-h4")?.textContent).toBe("Detail");
    expect(container.querySelector("h6.md-h6")?.textContent).toBe("Note");
    expect(container.querySelector("hr.md-hr")).not.toBeNull();
    expect(container.querySelector("del.md-del")?.textContent).toBe("old");
    const checks = Array.from(
      container.querySelectorAll("input.md-task-check"),
    ) as HTMLInputElement[];
    expect(checks.length).toBe(2);
    expect(checks[0].checked).toBe(true);
    expect(checks[1].checked).toBe(false);
    const taskTexts = Array.from(container.querySelectorAll(".md-task-item")).map((li) =>
      li.textContent?.trim(),
    );
    expect(taskTexts).toEqual(["Done", "Todo"]);
  });

  it("renders nested lists and ordered lists with custom start", () => {
    const container = document.createElement("div");
    const md = ["- parent", "  - child", "", "3. third", "4. fourth"].join("\n");

    render(renderMarkdown(md, "m10"), container);

    expect(container.querySelectorAll("ul.md-list ul.md-list li").length).toBe(1);
    const ol = container.querySelector("ol.md-list") as HTMLOListElement;
    expect(ol).not.toBeNull();
    expect(ol.getAttribute("start")).toBe("3");
  });

  it("renders nested inline formatting, bare autolinks, and backslash escapes", () => {
    const container = document.createElement("div");
    const md =
      "**`code`** and **[link](https://example.com)** and ***both*** and https://example.org and \\*literal\\*";

    render(renderMarkdown(md, "m11"), container);

    expect(container.querySelector("strong code.inline-code")?.textContent).toBe("code");
    expect(container.querySelector("strong a.md-link")?.getAttribute("href")).toBe(
      "https://example.com",
    );
    expect(container.querySelector("strong em, em strong")?.textContent).toBe("both");
    const links = Array.from(container.querySelectorAll("a.md-link")).map((a) =>
      a.getAttribute("href"),
    );
    expect(links).toContain("https://example.org");
    expect(container.textContent).toContain("*literal*");
  });

  it("handles escaped pipes and inline code pipes inside tables", () => {
    const container = document.createElement("div");
    const md = ["| Expr | Escaped |", "| --- | --- |", "| `a \\| b` | x \\| y |"].join("\n");

    render(renderMarkdown(md, "m12"), container);

    const cells = Array.from(container.querySelectorAll("table tbody td")).map((td) =>
      td.textContent?.trim(),
    );
    expect(cells).toEqual(["a | b", "x | y"]);
  });

  it("renders nested blocks inside blockquotes", () => {
    const container = document.createElement("div");
    const md = ["> - item", ">", "> **bold**"].join("\n");

    render(renderMarkdown(md, "m13"), container);

    expect(container.querySelector("blockquote.md-quote ul.md-list li")?.textContent).toBe("item");
    expect(container.querySelector("blockquote.md-quote strong")?.textContent).toBe("bold");
  });

  it("preserves entities without double escaping and blocks raw html scripts", () => {
    const container = document.createElement("div");
    const md = [
      "`a < b && c > d`",
      "",
      "```go",
      "type Filter func(<-chan string)",
      "```",
      "",
      "<script>alert(1)</script>",
    ].join("\n");

    render(renderMarkdown(md, "m14"), container);

    expect(container.querySelector("code.inline-code")?.textContent).toBe("a < b && c > d");
    expect(container.querySelector(".md-pre code")?.textContent).toBe(
      "type Filter func(<-chan string)",
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
  });

  it("does not inject template newlines or indentation into paragraphs or inline code", () => {
    const container = document.createElement("div");
    render(renderMarkdown("Hello `world`", "m15"), container);

    expect(container.querySelector("p.md-p")?.textContent).toBe("Hello world");
    expect(container.querySelector("code.inline-code")?.textContent).toBe("world");
  });
});
