import { LitElement, html } from "lit";
import { afterEach, describe, expect, it } from "vitest";
import { HeightResizerController, heightResizerStyles } from "./height-resizer";

class ResizableDummy extends LitElement {
  resizer = new HeightResizerController(this, {
    min: 180,
    max: 600,
    measure: () => 300,
  });

  static override styles = [heightResizerStyles];

  override render() {
    return html`
      <div class="body" style=${this.resizer.bodyStyle()}>content</div>
      ${this.resizer.render()}
    `;
  }
}

customElements.define("resizable-dummy", ResizableDummy);

describe("HeightResizerController", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("updates and clamps height on pointer drag", async () => {
    const el = new ResizableDummy();
    document.body.append(el);
    await el.updateComplete;

    const handle = el.shadowRoot?.querySelector(".mm-resizer") as HTMLElement;
    expect(handle).not.toBeNull();

    handle.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientY: 100 }));
    expect(el.resizer.resizing).toBe(true);

    window.dispatchEvent(new PointerEvent("pointermove", { clientY: 220 }));
    await el.updateComplete;
    expect(el.resizer.height).toBe(420);
    const body = el.shadowRoot?.querySelector(".body") as HTMLElement;
    expect(body.getAttribute("style")).toContain("height:420px");

    // Clamp to max (600)
    window.dispatchEvent(new PointerEvent("pointermove", { clientY: 900 }));
    await el.updateComplete;
    expect(el.resizer.height).toBe(600);

    // Clamp to min (180)
    window.dispatchEvent(new PointerEvent("pointermove", { clientY: -500 }));
    await el.updateComplete;
    expect(el.resizer.height).toBe(180);

    window.dispatchEvent(new PointerEvent("pointerup"));
    expect(el.resizer.resizing).toBe(false);
  });

  it("hides resizer and clears inline style when expanded/hidden", () => {
    const el = new ResizableDummy();
    el.resizer.height = 400;
    expect(el.resizer.bodyStyle(true)).toBe("");
    expect(el.resizer.render(true)).toBeNull();
  });

  it("cleans up window listeners on disconnect", async () => {
    const el = new ResizableDummy();
    document.body.append(el);
    await el.updateComplete;

    const handle = el.shadowRoot?.querySelector(".mm-resizer") as HTMLElement;
    handle.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientY: 100 }));
    el.remove();

    window.dispatchEvent(new PointerEvent("pointermove", { clientY: 250 }));
    expect(el.resizer.resizing).toBe(false);
    expect(el.resizer.height).toBeUndefined();
  });
});
