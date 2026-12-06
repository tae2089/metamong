import { LitElement, html } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipController, tooltipStyles } from "./tooltip";

class TooltipHost extends LitElement {
  static override styles = [tooltipStyles];
  private readonly tooltip = new TooltipController(this);

  override render() {
    return html`
      <button type="button" class="target" data-tooltip="Helpful action">Act</button>
      ${this.tooltip.render()}
    `;
  }
}
customElements.define("test-tooltip-host", TooltipHost);

describe("TooltipController", () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  async function mountHost(): Promise<TooltipHost> {
    const host = new TooltipHost();
    document.body.append(host);
    await host.updateComplete;
    return host;
  }

  it("waits 1s on pointerover before showing tooltip and cancels if pointerout occurs early", async () => {
    const host = await mountHost();
    const btn = host.shadowRoot?.querySelector(".target") as HTMLButtonElement;

    vi.useFakeTimers();

    btn.dispatchEvent(new Event("pointerover", { bubbles: true }));
    await host.updateComplete;
    expect(host.shadowRoot?.querySelector('[role="tooltip"]')).toBeNull();

    vi.advanceTimersByTime(999);
    await host.updateComplete;
    expect(host.shadowRoot?.querySelector('[role="tooltip"]')).toBeNull();

    // Leaving early cancels the pending timer
    btn.dispatchEvent(new Event("pointerout", { bubbles: true }));
    vi.advanceTimersByTime(1000);
    await host.updateComplete;
    expect(host.shadowRoot?.querySelector('[role="tooltip"]')).toBeNull();

    // Staying hovered for full 1000ms displays the tooltip
    btn.dispatchEvent(new Event("pointerover", { bubbles: true }));
    vi.advanceTimersByTime(1000);
    await host.updateComplete;
    const tip = host.shadowRoot?.querySelector('[role="tooltip"]') as HTMLElement | null;
    expect(tip).not.toBeNull();
    expect(tip?.textContent?.trim()).toBe("Helpful action");

    // Hides immediately on pointerdown
    btn.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await host.updateComplete;
    expect(host.shadowRoot?.querySelector('[role="tooltip"]')).toBeNull();
  });

  it("waits 1s on focusin and hides on focusout or scroll", async () => {
    const host = await mountHost();
    const btn = host.shadowRoot?.querySelector(".target") as HTMLButtonElement;

    vi.useFakeTimers();

    btn.dispatchEvent(new Event("focusin", { bubbles: true }));
    vi.advanceTimersByTime(999);
    await host.updateComplete;
    expect(host.shadowRoot?.querySelector('[role="tooltip"]')).toBeNull();

    vi.advanceTimersByTime(1);
    await host.updateComplete;
    expect(host.shadowRoot?.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(
      "Helpful action",
    );

    btn.dispatchEvent(new Event("focusout", { bubbles: true }));
    await host.updateComplete;
    expect(host.shadowRoot?.querySelector('[role="tooltip"]')).toBeNull();

    btn.dispatchEvent(new Event("focusin", { bubbles: true }));
    vi.advanceTimersByTime(1000);
    await host.updateComplete;
    expect(host.shadowRoot?.querySelector('[role="tooltip"]')).not.toBeNull();

    host.shadowRoot?.dispatchEvent(new Event("scroll", { bubbles: false }));
    await host.updateComplete;
    expect(host.shadowRoot?.querySelector('[role="tooltip"]')).toBeNull();
  });
});
