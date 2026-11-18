import { LitElement, css, html } from "lit";
import type { Result } from "vega-embed";
import { prepareSpec } from "./vega";

/** Vega is large, so it loads with the first chart, not with the app. */
const vega = () => Promise.all([import("vega-embed"), import("vega")]);

/** A loader that loads nothing and opens no link (docs/security.md §4). */
function refusingLoader(vegaLoader: typeof import("vega").loader) {
  const l = vegaLoader();
  const refuse = () => Promise.reject(new Error("external resources are blocked"));
  l.load = refuse;
  l.sanitize = refuse;
  return l;
}

/** Draws one Vega-Lite spec with vega-embed. Errors stay inside this element. */
export class MetamongVegaChart extends LitElement {
  static override properties = {
    spec: { attribute: false },
    error: { state: true },
  };

  declare spec: unknown;
  declare error: string;

  private result?: Result;
  /** Bumped on each draw so a late, older draw is dropped. */
  private seq = 0;

  static override styles = css`
    :host {
      display: block;
      min-width: 0;
      overflow-x: auto;
    }
    .error {
      color: #ff8a8a;
      font-size: 12px;
      margin: 0;
    }
  `;

  constructor() {
    super();
    this.spec = undefined;
    this.error = "";
  }

  override render() {
    return html`
      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : null}
      <div class="chart"></div>
    `;
  }

  override updated(changed: Map<string, unknown>) {
    if (changed.has("spec")) void this.draw();
  }

  override connectedCallback() {
    super.connectedCallback();
    // Leaving the DOM finalized the view, so a card moved back in draws again.
    if (this.hasUpdated) void this.draw();
  }

  override disconnectedCallback() {
    this.seq++;
    this.finalize();
    super.disconnectedCallback();
  }

  private finalize() {
    this.result?.finalize();
    this.result = undefined;
  }

  private async draw() {
    const seq = ++this.seq;
    this.finalize();
    const chart = this.renderRoot.querySelector<HTMLElement>(".chart");
    if (!chart) return;
    // Each draw gets its own container, so a late older draw cannot cover a newer one.
    const target = document.createElement("div");
    chart.replaceChildren(target);
    const prepared = prepareSpec(this.spec);
    if ("error" in prepared) {
      this.error = prepared.error;
      return;
    }
    this.error = "";
    try {
      const [{ default: embed }, { loader }] = await vega();
      if (seq !== this.seq) return;
      const result = await embed(target, prepared.spec, {
        mode: "vega-lite",
        actions: false,
        renderer: "svg",
        loader: refusingLoader(loader),
      });
      if (seq !== this.seq) {
        result.finalize();
        target.remove();
        return;
      }
      this.result = result;
    } catch (err) {
      if (seq !== this.seq) return;
      target.remove();
      this.error = `차트를 그릴 수 없습니다: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
}

customElements.define("metamong-vega-chart", MetamongVegaChart);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-vega-chart": MetamongVegaChart;
  }
}
