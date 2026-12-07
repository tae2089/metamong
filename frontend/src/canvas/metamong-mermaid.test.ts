import { afterEach, describe, expect, it, vi } from "vitest";
import type { MetamongMermaid as MetamongMermaidEl } from "./metamong-mermaid";

const renderMock = vi.fn<(id: string, code: string) => Promise<{ svg: string }>>();

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    render: (id: string, code: string) => renderMock(id, code),
  },
}));

const { MetamongMermaid, sanitizeSvgElement } = await import("./metamong-mermaid");

describe("metamong-mermaid", () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.clearAllMocks();
  });

  async function mount(payload: unknown): Promise<MetamongMermaidEl> {
    const el = new MetamongMermaid();
    el.payload = payload;
    document.body.append(el);
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    return el;
  }

  it("strips script, foreignObject, on* handlers, and javascript: hrefs from SVG", () => {
    const parser = new DOMParser();
    const doc = parser.parseFromString(
      `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">
        <script>alert(1)</script>
        <foreignObject><div>xss</div></foreignObject>
        <a href="javascript:alert(1)"><rect width="10" height="10" onclick="alert(2)" /></a>
        <g><text>Safe</text></g>
      </svg>`,
      "image/svg+xml",
    );
    const clean = sanitizeSvgElement(doc.documentElement);
    expect(clean).not.toBeNull();
    expect(clean?.querySelector("script")).toBeNull();
    expect(clean?.querySelector("foreignObject")).toBeNull();
    expect(clean?.hasAttribute("onload")).toBe(false);
    expect(clean?.querySelector("rect")?.hasAttribute("onclick")).toBe(false);
    expect(clean?.querySelector("a")?.hasAttribute("href")).toBe(false);
    expect(clean?.querySelector("text")?.textContent).toBe("Safe");
  });

  it("renders mermaid diagram, copies code, and toggles zoom/expand", async () => {
    renderMock.mockResolvedValue({
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="100" height="50"/></svg>',
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const el = await mount({
      caption: "Auth Flow",
      code: "sequenceDiagram\nClient->>API: Login",
    });

    expect(renderMock).toHaveBeenCalledTimes(1);
    expect(el.shadowRoot?.querySelector(".mm-mermaid-stage svg")).not.toBeNull();
    expect(el.shadowRoot?.textContent).toContain("Auth Flow");

    const copyBtn = el.shadowRoot?.querySelector('[data-action="copy-code"]') as HTMLButtonElement;
    copyBtn.click();
    await el.updateComplete;
    expect(writeText).toHaveBeenCalledWith("sequenceDiagram\nClient->>API: Login");

    const zoomInBtn = el.shadowRoot?.querySelector('[data-action="zoom-in"]') as HTMLButtonElement;
    zoomInBtn.click();
    await el.updateComplete;
    const svg = el.shadowRoot?.querySelector(".mmd-inner svg") as SVGElement;
    expect(svg.style.width).toBe("125px");
    expect(svg.style.height).toBe("63px");
    const inner = el.shadowRoot?.querySelector(".mmd-inner") as HTMLElement;
    expect(inner.style.transform).toBe("");
  });

  it("shows error message when mermaid render fails", async () => {
    renderMock.mockRejectedValue(new Error("Parse error on line 1"));
    const el = await mount({ code: "invalid mermaid" });
    expect(el.shadowRoot?.querySelector(".mmd-err")?.textContent).toContain("Parse error");
  });
});
