import { afterEach, describe, expect, it, vi } from "vitest";
import { MetamongMarkdownCard, extractHeadings } from "./metamong-markdown-card";

describe("metamong-markdown-card", () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  async function mount(payload: unknown): Promise<MetamongMarkdownCard> {
    const el = new MetamongMarkdownCard();
    el.payload = payload;
    document.body.append(el);
    await el.updateComplete;
    return el;
  }

  it("extracts headings for TOC, renders safe markdown, and copies source", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const content = [
      "# Executive Summary",
      "Overview paragraph with **bold** text.",
      "## Metrics",
      "| Name | Value |",
      "| --- | --- |",
      "| CPU | 42% |",
    ].join("\n");

    expect(extractHeadings(content).map((h) => h.text)).toEqual(["Executive Summary", "Metrics"]);

    const el = await mount({ content, showToc: true });
    expect(el.shadowRoot?.querySelectorAll(".md-toc-item").length).toBe(2);
    expect(el.shadowRoot?.querySelector(".md-body table")).not.toBeNull();
    expect(el.shadowRoot?.querySelector(".md-body strong")?.textContent).toBe("bold");

    const copyBtn = el.shadowRoot?.querySelector('[data-action="copy-md"]') as HTMLButtonElement;
    copyBtn.click();
    await el.updateComplete;
    expect(writeText).toHaveBeenCalledWith(content);
  });

  it("handles malformed payload gracefully", async () => {
    const el = await mount({ notContent: 123 });
    expect(el.shadowRoot?.querySelector(".md-empty")).not.toBeNull();
  });
});
