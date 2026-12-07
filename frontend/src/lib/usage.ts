import { msg, str } from "@lit/localize";
import { html } from "lit";
import type { SessionUsage } from "./wails";

/** One account usage window Claude reports, such as the five-hour limit. */
type RateWindow = NonNullable<SessionUsage["rate_limits"]>["five_hour"];

export function usagePercent(value: number) {
  return value.toLocaleString(undefined, { maximumFractionDigits: 1 }) + "%";
}

/** A list item with a usage window and, when known, when it resets. */
export function renderRateDetail(label: string, window?: RateWindow) {
  if (!window) return null;
  const reset = window.resets_at ? new Date(window.resets_at * 1000) : null;
  return html`<li>
    ${msg(str`${label} usage ${usagePercent(window.used_percentage)}`)}
    ${reset ? html`<small>${msg(str`Resets · ${reset.toLocaleString()}`)}</small>` : null}
  </li>`;
}
