import { afterEach, describe, expect, it, vi } from "vitest";
import { MetamongDiffViewer, computeLineDiff } from "./metamong-diff-viewer";

describe("metamong-diff-viewer", () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  async function mount(payload: unknown): Promise<MetamongDiffViewer> {
    const el = new MetamongDiffViewer();
    el.payload = payload;
    document.body.append(el);
    await el.updateComplete;
    return el;
  }

  it("computes line diff and switches between unified and split views", async () => {
    const ops = computeLineDiff("a\nb\nc", "a\nx\nc\nd");
    expect(ops.some((o) => o.kind === "del" && o.text === "b")).toBe(true);
    expect(ops.some((o) => o.kind === "add" && o.text === "x")).toBe(true);
    expect(ops.some((o) => o.kind === "add" && o.text === "d")).toBe(true);

    const el = await mount({
      beforeLabel: "old.yaml",
      afterLabel: "new.yaml",
      before: "port: 8080\nmode: dev",
      after: "port: 9090\nmode: dev\nlog: info",
    });

    expect(el.shadowRoot?.querySelector(".dv-stats")?.textContent).toContain("+2");
    expect(el.shadowRoot?.querySelector(".dv-stats")?.textContent).toContain("-1");
    expect(el.shadowRoot?.querySelectorAll(".dv-row-del").length).toBe(1);
    expect(el.shadowRoot?.querySelectorAll(".dv-row-add").length).toBe(2);

    const splitBtn = el.shadowRoot?.querySelector('[data-mode="split"]') as HTMLButtonElement;
    splitBtn.click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".dv-split")).not.toBeNull();
  });

  it("renders JSON tree mode with collapse/expand, search, and copy path", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const el = await mount({
      label: "Config",
      json: {
        server: { port: 8080, host: "127.0.0.1" },
        tags: ["alpha", "beta"],
      },
    });

    expect(el.shadowRoot?.textContent).toContain("127.0.0.1");

    const copyBtn = el.shadowRoot?.querySelector(
      '[data-path="$.server.port"]',
    ) as HTMLButtonElement;
    expect(copyBtn).toBeTruthy();
    copyBtn.click();
    await el.updateComplete;
    expect(writeText).toHaveBeenCalledWith("$.server.port");

    const search = el.shadowRoot?.querySelector('input[type="search"]') as HTMLInputElement;
    search.value = "beta";
    search.dispatchEvent(new Event("input"));
    await el.updateComplete;
    expect(el.shadowRoot?.textContent).toContain("beta");
  });

  it("handles malformed payload gracefully", async () => {
    const el = await mount({ invalid: true });
    expect(el.shadowRoot?.querySelector(".dv-empty")).not.toBeNull();
  });

  it("resizes body height when dragging the bottom resizer", async () => {
    const el = await mount({ before: "line1", after: "line2" });
    const resizer = el.shadowRoot?.querySelector(".mm-resizer") as HTMLElement;
    expect(resizer).not.toBeNull();

    resizer.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientY: 100 }));
    window.dispatchEvent(new PointerEvent("pointermove", { clientY: 220 }));
    window.dispatchEvent(new PointerEvent("pointerup"));
    await el.updateComplete;

    const body = el.shadowRoot?.querySelector(".dv-body") as HTMLElement;
    expect(body.getAttribute("style")).toContain("height:480px");
  });
});
