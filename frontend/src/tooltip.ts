import {
  css,
  html,
  nothing,
  type ReactiveController,
  type ReactiveControllerHost,
  type TemplateResult,
} from "lit";

export const tooltipStyles = css`
  .mm-tooltip {
    position: fixed;
    z-index: 9999;
    pointer-events: none;
    background: #eceef2;
    color: #111318;
    font-size: 12px;
    font-weight: 500;
    line-height: 1.4;
    padding: 7px 12px;
    border-radius: 10px;
    max-width: 280px;
    white-space: normal;
    word-break: keep-all;
    box-shadow:
      0 6px 20px rgba(0, 0, 0, 0.42),
      0 0 0 1px rgba(0, 0, 0, 0.08);
    opacity: 0;
    transition: opacity 110ms ease;
  }
  .mm-tooltip.visible {
    opacity: 1;
  }
  .mm-tooltip::after {
    content: "";
    position: absolute;
    width: 8px;
    height: 8px;
    background: #eceef2;
    left: var(--arrow-x, 50%);
    bottom: -4px;
    transform: translateX(-50%) rotate(45deg);
  }
  .mm-tooltip.mm-tooltip-bottom::after {
    bottom: auto;
    top: -4px;
  }
`;

export type TooltipHost = ReactiveControllerHost &
  HTMLElement & {
    renderRoot: DocumentFragment | HTMLElement;
  };

/** Shows an instant Orca-style tooltip for elements with `[data-tooltip]` inside `host.renderRoot`. */
export class TooltipController implements ReactiveController {
  private readonly host: TooltipHost;
  private readonly delayMs: number;
  private text = "";
  private anchor: HTMLElement | null = null;
  private pendingAnchor: HTMLElement | null = null;
  private showTimer?: ReturnType<typeof setTimeout>;
  private positioned = false;

  constructor(host: TooltipHost, delayMs = 1000) {
    this.host = host;
    this.delayMs = delayMs;
    host.addController(this);
  }

  hostConnected(): void {
    const root = this.host.renderRoot;
    root.addEventListener("pointerover", this.onPointerOver);
    root.addEventListener("pointerout", this.onPointerOut);
    root.addEventListener("focusin", this.onFocusIn);
    root.addEventListener("focusout", this.onFocusOut);
    root.addEventListener("pointerdown", this.onDismiss);
    root.addEventListener("scroll", this.onDismiss, true);
  }

  hostDisconnected(): void {
    const root = this.host.renderRoot;
    root.removeEventListener("pointerover", this.onPointerOver);
    root.removeEventListener("pointerout", this.onPointerOut);
    root.removeEventListener("focusin", this.onFocusIn);
    root.removeEventListener("focusout", this.onFocusOut);
    root.removeEventListener("pointerdown", this.onDismiss);
    root.removeEventListener("scroll", this.onDismiss, true);
    this.clearTimer();
    this.anchor = null;
    this.text = "";
    this.positioned = false;
  }

  hostUpdated(): void {
    if (!this.anchor || !this.text || this.positioned) return;
    const tip = this.host.renderRoot.querySelector(".mm-tooltip") as HTMLElement | null;
    if (!tip) return;

    const ar = this.anchor.getBoundingClientRect();
    const tr = tip.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const pad = 8;
    const gap = 8;
    const anchorCenterX = ar.left + ar.width / 2;
    const left = Math.min(
      Math.max(anchorCenterX - tr.width / 2, pad),
      Math.max(pad, vw - tr.width - pad),
    );
    const flipBottom = ar.top - tr.height - gap < pad;
    const top = flipBottom ? ar.bottom + gap : ar.top - tr.height - gap;
    const arrowX = Math.min(Math.max(anchorCenterX - left, 12), Math.max(12, tr.width - 12));

    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
    tip.style.setProperty("--arrow-x", `${arrowX}px`);
    tip.classList.toggle("mm-tooltip-bottom", flipBottom);
    tip.classList.add("visible");
    this.positioned = true;
  }

  render(): TemplateResult | typeof nothing {
    if (!this.text) return nothing;
    return html`<div class="mm-tooltip" role="tooltip">${this.text}</div>`;
  }

  private findTrigger(target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof Element)) return null;
    return target.closest("[data-tooltip]") as HTMLElement | null;
  }

  private clearTimer(): void {
    if (this.showTimer !== undefined) {
      clearTimeout(this.showTimer);
      this.showTimer = undefined;
    }
    this.pendingAnchor = null;
  }

  private scheduleShow(el: HTMLElement): void {
    const nextText = (el.getAttribute("data-tooltip") ?? "").trim();
    if (!nextText) {
      this.hide();
      return;
    }
    if (this.anchor === el && this.text === nextText && this.positioned) return;
    if (this.pendingAnchor === el && this.showTimer !== undefined) return;
    this.hide();
    this.pendingAnchor = el;
    this.showTimer = setTimeout(() => {
      this.showTimer = undefined;
      this.pendingAnchor = null;
      this.showNow(el);
    }, this.delayMs);
  }

  private showNow(el: HTMLElement): void {
    const nextText = (el.getAttribute("data-tooltip") ?? "").trim();
    if (!nextText) {
      this.hide();
      return;
    }
    if (this.anchor === el && this.text === nextText && this.positioned) return;
    this.anchor = el;
    this.text = nextText;
    this.positioned = false;
    this.host.requestUpdate();
  }

  private hide(): void {
    this.clearTimer();
    if (!this.anchor && !this.text) return;
    this.anchor = null;
    this.text = "";
    this.positioned = false;
    this.host.requestUpdate();
  }

  private readonly onPointerOver = (e: Event): void => {
    const el = this.findTrigger(e.target);
    if (el) {
      this.scheduleShow(el);
    }
  };

  private readonly onPointerOut = (e: Event): void => {
    const active = this.anchor ?? this.pendingAnchor;
    if (!active) return;
    const pe = e as PointerEvent;
    const next = this.findTrigger(pe.relatedTarget);
    if (next === active) return;
    this.hide();
  };

  private readonly onFocusIn = (e: Event): void => {
    const el = this.findTrigger(e.target);
    if (el) {
      this.scheduleShow(el);
    }
  };

  private readonly onFocusOut = (): void => {
    this.hide();
  };

  private readonly onDismiss = (): void => {
    this.hide();
  };
}
