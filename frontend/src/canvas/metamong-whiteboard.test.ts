import { afterEach, describe, expect, it } from "vitest";
import { MetamongWhiteboard, computeArrowEndpoints, isLightFill } from "./metamong-whiteboard";

describe("metamong-whiteboard", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  async function mount(payload: unknown): Promise<MetamongWhiteboard> {
    const el = new MetamongWhiteboard();
    el.payload = payload;
    document.body.append(el);
    await el.updateComplete;
    return el;
  }

  it("renders AI-supplied shapes, labels, paths, and connected arrows", async () => {
    const el = await mount({
      elements: [
        { id: "n1", type: "rect", x: 20, y: 40, w: 120, h: 60, label: "Client" },
        { id: "n2", type: "ellipse", x: 240, y: 40, w: 120, h: 60, label: "API" },
        { id: "n3", type: "diamond", x: 140, y: 150, w: 100, h: 60, label: "Auth?" },
        { id: "t1", type: "text", x: 20, y: 15, label: "System Flow" },
        {
          id: "p1",
          type: "path",
          points: [
            [10, 220],
            [60, 240],
          ],
        },
        { id: "a1", type: "arrow", from: "n1", to: "n2", label: "HTTPS" },
      ],
    });

    expect(el.shadowRoot?.querySelectorAll("svg rect.wb-shape").length).toBe(1);
    expect(el.shadowRoot?.querySelectorAll("svg ellipse.wb-shape").length).toBe(1);
    expect(el.shadowRoot?.querySelectorAll("svg polygon.wb-shape").length).toBe(1);
    expect(el.shadowRoot?.querySelectorAll("svg path.wb-pen").length).toBe(1);
    expect(el.shadowRoot?.querySelectorAll("svg line.wb-arrow").length).toBe(1);
    expect(el.shadowRoot?.textContent).toContain("Client");
    expect(el.shadowRoot?.textContent).toContain("HTTPS");

    const pts = computeArrowEndpoints(
      { id: "a1", type: "arrow", x: 0, y: 0, from: "n1", to: "n2" },
      [
        { id: "n1", type: "rect", x: 20, y: 40, w: 120, h: 60 },
        { id: "n2", type: "ellipse", x: 240, y: 40, w: 120, h: 60 },
      ],
    );
    expect(pts.x1).toBe(140);
    expect(pts.x2).toBe(240);
    expect(pts.y1).toBe(70);
    expect(pts.y2).toBe(70);
  });

  it("draws a new rectangle on pointer drag and supports eraser + undo", async () => {
    const el = await mount({ elements: [] });
    const rectBtn = el.shadowRoot?.querySelector('[data-tool="rect"]') as HTMLButtonElement;
    rectBtn.click();
    await el.updateComplete;

    const svg = el.shadowRoot?.querySelector("svg.wb-svg") as SVGSVGElement;
    svg.dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 20, clientY: 20, button: 0, bubbles: true }),
    );
    svg.dispatchEvent(
      new PointerEvent("pointermove", { clientX: 120, clientY: 80, bubbles: true }),
    );
    svg.dispatchEvent(new PointerEvent("pointerup", { clientX: 120, clientY: 80, bubbles: true }));
    await el.updateComplete;

    expect(el.shadowRoot?.querySelectorAll("svg rect.wb-shape").length).toBe(1);

    // Erase the newly created shape
    const eraserBtn = el.shadowRoot?.querySelector('[data-tool="eraser"]') as HTMLButtonElement;
    eraserBtn.click();
    await el.updateComplete;

    const drawn = el.shadowRoot?.querySelector("svg rect.wb-shape") as SVGRectElement;
    drawn.dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true }));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelectorAll("svg rect.wb-shape").length).toBe(0);

    // Undo restores the deleted shape
    const undoBtn = el.shadowRoot?.querySelector('[data-action="undo"]') as HTMLButtonElement;
    undoBtn.click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelectorAll("svg rect.wb-shape").length).toBe(1);
  });

  it("updates zoom readout with zoom-in, zoom-out, and fit buttons", async () => {
    const el = await mount({
      elements: [{ id: "n1", type: "rect", x: 10, y: 10, w: 100, h: 60 }],
    });

    const zoomLabel = () => el.shadowRoot?.querySelector(".wb-zoom-pct")?.textContent?.trim();
    expect(zoomLabel()).toBe("100%");

    (el.shadowRoot?.querySelector('[data-action="zoom-in"]') as HTMLButtonElement).click();
    await el.updateComplete;
    expect(zoomLabel()).toBe("120%");

    (el.shadowRoot?.querySelector('[data-action="zoom-out"]') as HTMLButtonElement).click();
    await el.updateComplete;
    expect(zoomLabel()).toBe("100%");

    (el.shadowRoot?.querySelector('[data-action="fit"]') as HTMLButtonElement).click();
    await el.updateComplete;
    expect(zoomLabel()).toMatch(/%$/);
  });

  it("picks dark label color on light pastel fills and light label color on dark fills", async () => {
    expect(isLightFill("#e0f2fe")).toBe(true);
    expect(isLightFill("#ffffff")).toBe(true);
    expect(isLightFill("#1e293b")).toBe(false);
    expect(isLightFill("rgba(96, 165, 250, 0.08)")).toBe(false);
    expect(isLightFill(undefined)).toBe(false);

    const el = await mount({
      elements: [
        { id: "light", type: "rect", x: 10, y: 10, w: 120, h: 60, fill: "#e0f2fe", label: "Light" },
        { id: "dark", type: "rect", x: 160, y: 10, w: 120, h: 60, fill: "#1e293b", label: "Dark" },
      ],
    });
    const labels = Array.from(el.shadowRoot?.querySelectorAll("text.wb-label") ?? []);
    expect(labels[0]?.getAttribute("fill")).toBe("#111827");
    expect(labels[1]?.getAttribute("fill")).toBe("#e8eaed");
  });

  it("resizes whiteboard height via bottom drag handle and toggles expand mode", async () => {
    const el = await mount({ elements: [] });
    const wrap = el.shadowRoot?.querySelector(".wb-wrap") as HTMLElement;
    const resizer = el.shadowRoot?.querySelector(".wb-resizer") as HTMLElement;
    expect(resizer).not.toBeNull();
    expect(wrap.style.height).toBe("460px");

    resizer.dispatchEvent(
      new PointerEvent("pointerdown", { clientY: 500, button: 0, bubbles: true }),
    );
    window.dispatchEvent(new PointerEvent("pointermove", { clientY: 620 }));
    window.dispatchEvent(new PointerEvent("pointerup", { clientY: 620 }));
    await el.updateComplete;
    expect(wrap.style.height).toBe("580px");

    const expandBtn = el.shadowRoot?.querySelector('[data-action="expand"]') as HTMLButtonElement;
    expandBtn.click();
    await el.updateComplete;
    expect(wrap.classList.contains("expanded")).toBe(true);

    wrap.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await el.updateComplete;
    expect(wrap.classList.contains("expanded")).toBe(false);
  });
});
