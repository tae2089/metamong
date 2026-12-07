import { html, render, type TemplateResult } from "lit";
import { describe, expect, it } from "vitest";
import { findTextRanges } from "./text-find";

function root(content: TemplateResult | string) {
  const element = document.createElement("div");
  render(content, element);
  return element;
}

describe("findTextRanges", () => {
  it("finds every occurrence in order, ignoring case", () => {
    const first = root("Apple and apple");
    const second = root(
      html`<p>no fruit</p>
        <p>APPLE pie</p>`,
    );

    const ranges = findTextRanges([first, second], "apple");

    expect(ranges.map((range) => range.toString())).toEqual(["Apple", "apple", "APPLE"]);
    expect(ranges[2].startContainer.parentElement?.tagName).toBe("P");
  });

  it("matches text split across elements", () => {
    const ranges = findTextRanges([root(html`<span>ap</span><b>ple</b>s`)], "apples");

    expect(ranges.map((range) => range.toString())).toEqual(["apples"]);
  });

  it("does not overlap matches", () => {
    expect(findTextRanges([root("aaaa")], "aa")).toHaveLength(2);
  });

  it("finds nothing for an empty or blank query", () => {
    expect(findTextRanges([root("text")], "")).toEqual([]);
    expect(findTextRanges([root("text")], "  ")).toEqual([]);
  });
});
