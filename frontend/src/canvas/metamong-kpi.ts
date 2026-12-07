import { msg } from "@lit/localize";
import { LitElement, css, html, svg, type PropertyValues } from "lit";
import { HeightResizerController, heightResizerStyles } from "../components/height-resizer";

export type KpiTrend = "up" | "down" | "flat";
export type KpiStatus = "ok" | "warn" | "error";

export interface KpiItem {
  label: string;
  value: string | number;
  unit?: string;
  delta?: string;
  trend?: KpiTrend;
  status?: KpiStatus;
  sparkline?: number[];
  subtitle?: string;
}

export interface NormalizedKpi {
  items: KpiItem[];
  columns?: number;
  valid: boolean;
}

const VALID_TRENDS = new Set<string>(["up", "down", "flat"]);
const VALID_STATUS = new Set<string>(["ok", "warn", "error"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/** Normalizes an untrusted KPI payload into typed metric items. */
export function normalizeKpiPayload(raw: unknown): NormalizedKpi {
  if (!isRecord(raw) || !Array.isArray(raw.items)) {
    return { items: [], valid: false };
  }
  const items: KpiItem[] = [];
  for (const entry of raw.items) {
    if (!isRecord(entry)) continue;
    const label = typeof entry.label === "string" ? entry.label : "";
    const value =
      typeof entry.value === "string" || typeof entry.value === "number" ? entry.value : "—";
    const sparkline = Array.isArray(entry.sparkline)
      ? entry.sparkline.filter((n): n is number => typeof n === "number" && Number.isFinite(n))
      : undefined;
    items.push({
      label,
      value,
      unit: typeof entry.unit === "string" ? entry.unit : undefined,
      delta: typeof entry.delta === "string" ? entry.delta : undefined,
      trend:
        typeof entry.trend === "string" && VALID_TRENDS.has(entry.trend)
          ? (entry.trend as KpiTrend)
          : undefined,
      status:
        typeof entry.status === "string" && VALID_STATUS.has(entry.status)
          ? (entry.status as KpiStatus)
          : undefined,
      sparkline: sparkline && sparkline.length >= 2 ? sparkline : undefined,
      subtitle: typeof entry.subtitle === "string" ? entry.subtitle : undefined,
    });
  }
  const columns =
    typeof raw.columns === "number" && Number.isInteger(raw.columns) && raw.columns >= 1
      ? Math.min(6, raw.columns)
      : undefined;
  return { items, columns, valid: true };
}

function sparklinePoints(values: number[]): string {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  return values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * 100;
      const y = 24 - ((v - min) / span) * 20 - 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

function formatKpiValue(v: string | number): string {
  if (typeof v === "number" && Number.isFinite(v)) {
    return v.toLocaleString();
  }
  return String(v);
}

/** Metric scorecard grid for kind "kpi" surface cards. */
export class MetamongKpi extends LitElement {
  static override properties = {
    payload: { attribute: false },
  };

  declare payload: unknown;
  private data: NormalizedKpi = { items: [], valid: false };
  private resizer = new HeightResizerController(this, {
    min: 120,
    measure: () => this.shadowRoot?.querySelector(".kpi-wrap")?.clientHeight ?? 200,
  });

  static override styles = [
    heightResizerStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        border: 1px solid var(--mm-border, #2a303b);
        border-radius: 8px;
        overflow: hidden;
      }
      .kpi-wrap {
        overflow: auto;
        padding: 8px;
      }
      .kpi-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
        gap: 10px;
      }
      .kpi-tile {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 12px;
        border-radius: 8px;
        border: 1px solid var(--mm-border, #2a303b);
        background: var(--mm-panel, #131720);
      }
      .kpi-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }
      .kpi-label {
        font-size: 11px;
        font-weight: 500;
        color: var(--mm-muted, #9aa0a6);
        overflow-wrap: anywhere;
      }
      .kpi-dot {
        width: 8px;
        height: 8px;
        border-radius: 999px;
        flex: 0 0 auto;
      }
      .kpi-dot[data-status="ok"] {
        background: #34d399;
      }
      .kpi-dot[data-status="warn"] {
        background: #fbbf24;
      }
      .kpi-dot[data-status="error"] {
        background: #f87171;
      }
      .kpi-value-row {
        display: flex;
        align-items: baseline;
        gap: 5px;
        flex-wrap: wrap;
      }
      .kpi-value {
        font-size: 22px;
        font-weight: 700;
        color: var(--mm-text, #e8eaed);
        font-variant-numeric: tabular-nums;
        line-height: 1.15;
      }
      .kpi-unit {
        font-size: 11px;
        color: var(--mm-muted, #9aa0a6);
      }
      .kpi-meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-height: 20px;
      }
      .kpi-delta {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        background: rgba(255, 255, 255, 0.08);
        color: var(--mm-muted, #9aa0a6);
      }
      .kpi-delta[data-trend="up"] {
        background: rgba(52, 211, 153, 0.14);
        color: #34d399;
      }
      .kpi-delta[data-trend="down"] {
        background: rgba(248, 113, 113, 0.14);
        color: #f87171;
      }
      .kpi-subtitle {
        font-size: 11px;
        color: var(--mm-muted, #9aa0a6);
      }
      .kpi-spark {
        width: 100%;
        height: 26px;
        display: block;
      }
      .kpi-empty {
        margin: 0;
        padding: 20px 12px;
        text-align: center;
        color: var(--mm-muted, #9aa0a6);
        font-size: 12px;
      }
    `,
  ];

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("payload")) {
      this.data = normalizeKpiPayload(this.payload);
    }
  }

  override render() {
    if (!this.data.valid || this.data.items.length === 0) {
      return html`<p class="kpi-empty">${msg("No KPI metrics to display.")}</p>`;
    }

    const gridStyle = this.data.columns
      ? `grid-template-columns: repeat(${this.data.columns}, minmax(0, 1fr))`
      : "";

    return html`
      <div class="kpi-wrap" style=${this.resizer.bodyStyle()}>
        <div class="kpi-grid" style=${gridStyle}>
          ${this.data.items.map((item) => {
            const trendSymbol = item.trend === "up" ? "▲" : item.trend === "down" ? "▼" : "•";
            return html`
              <div class="kpi-tile">
                <div class="kpi-head">
                  <span class="kpi-label">${item.label}</span>
                  ${
                    item.status
                      ? html`<span class="kpi-dot" data-status=${item.status}></span>`
                      : null
                  }
                </div>
                <div class="kpi-value-row">
                  <span class="kpi-value">${formatKpiValue(item.value)}</span>
                  ${item.unit ? html`<span class="kpi-unit">${item.unit}</span>` : null}
                </div>
                ${
                  item.sparkline
                    ? svg`<svg class="kpi-spark" viewBox="0 0 100 26" preserveAspectRatio="none" aria-hidden="true">
                        <polyline
                          fill="none"
                          stroke="var(--mm-accent, #60a5fa)"
                          stroke-width="2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          points=${sparklinePoints(item.sparkline)}
                        />
                      </svg>`
                    : null
                }
                ${
                  item.delta || item.subtitle
                    ? html`
                        <div class="kpi-meta">
                          ${
                            item.delta
                              ? html`<span class="kpi-delta" data-trend=${item.trend ?? "flat"}>
                                  <span>${trendSymbol}</span>
                                  <span>${item.delta}</span>
                                </span>`
                              : html`<span></span>`
                          }
                          ${
                            item.subtitle
                              ? html`<span class="kpi-subtitle">${item.subtitle}</span>`
                              : null
                          }
                        </div>
                      `
                    : null
                }
              </div>
            `;
          })}
        </div>
      </div>
      ${this.resizer.render()}
    `;
  }
}

customElements.define("metamong-kpi", MetamongKpi);
