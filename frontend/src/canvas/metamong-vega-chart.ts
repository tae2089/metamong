import { msg, str } from "@lit/localize";
import { LitElement, css, html } from "lit";
import type { Result } from "vega-embed";
import { cssTokens } from "../lib/styles";
import { prepareSpec } from "../lib/vega";
import { errorText } from "../lib/errors";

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

/** Chart colours from the --mm-* tokens (docs/frontend.md), on a transparent background. */
function themeConfig(host: Element) {
  const token = cssTokens(host);
  const text = token("--mm-text");
  const muted = token("--mm-muted");
  const line = token("--mm-border-strong");
  return {
    background: "transparent",
    view: { stroke: line },
    axis: {
      domainColor: line,
      gridColor: token("--mm-border"),
      tickColor: line,
      labelColor: muted,
      titleColor: text,
    },
    legend: { labelColor: muted, titleColor: text },
    title: { color: text },
    header: { labelColor: muted, titleColor: text },
  };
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
      color: var(--mm-danger);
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
        // The app theme; the spec's own config still wins.
        config: themeConfig(this),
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
      this.error = msg(str`Could not draw the chart: ${errorText(err)}`);
    }
  }
}

customElements.define("metamong-vega-chart", MetamongVegaChart);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-vega-chart": MetamongVegaChart;
  }
}
