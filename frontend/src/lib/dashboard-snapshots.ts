import type { SavedBoxes } from "./canvas-layout";
import { exportSurfaceContent } from "./card-export";
import type { Surface } from "./wails";

export interface DashboardSnapshot {
  id: string;
  name: string;
  createdAt: string;
  surfaces: Surface[];
  layouts: SavedBoxes;
}

const STORAGE_KEY = "metamong.dashboardSnapshots";
const MAX_SNAPSHOTS = 30;

/** Filters out non-restorable surfaces (custom-mod, waiting forms) and clones safe fields. */
export function sanitizeSurfacesForExport(surfaces: Surface[]): Surface[] {
  return surfaces
    .filter((s) => s.kind !== "custom-mod" && s.input !== "waiting")
    .map((s) => ({
      id: s.id,
      kind: s.kind,
      title: s.title,
      page: s.page,
      display: s.display,
      layout: s.layout ? { ...s.layout } : undefined,
      payload: s.payload,
      revision: s.revision,
    }));
}

export function readDashboardSnapshots(): DashboardSnapshot[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is DashboardSnapshot =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as DashboardSnapshot).id === "string" &&
        typeof (item as DashboardSnapshot).name === "string" &&
        Array.isArray((item as DashboardSnapshot).surfaces),
    );
  } catch {
    return [];
  }
}

function writeDashboardSnapshots(list: DashboardSnapshot[]): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, MAX_SNAPSHOTS)));
    return true;
  } catch {
    return false;
  }
}

export function saveDashboardSnapshot(
  name: string,
  surfaces: Surface[],
  layouts: SavedBoxes,
): { snapshot: DashboardSnapshot; saved: boolean } {
  const trimmed = name.trim() || "Dashboard snapshot";
  const snapshot: DashboardSnapshot = {
    id: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: trimmed,
    createdAt: new Date().toISOString(),
    surfaces: sanitizeSurfacesForExport(surfaces),
    layouts: { ...layouts },
  };
  const saved = writeDashboardSnapshots([snapshot, ...readDashboardSnapshots()]);
  return { snapshot, saved };
}

export function deleteDashboardSnapshot(id: string): void {
  writeDashboardSnapshots(readDashboardSnapshots().filter((s) => s.id !== id));
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function renderCardBodyHtml(surface: Surface, displayTitle: string, renderedSvg?: string): string {
  if (surface.kind === "vega-lite" && renderedSvg && renderedSvg.trim().startsWith("<svg")) {
    // Embedding SVG as a base64 <img> data URL prevents any script or event-handler execution.
    const dataUrl = `data:image/svg+xml;base64,${utf8ToBase64(renderedSvg)}`;
    return `<div class="chart-wrap"><img class="chart-img" alt="${escapeHtml(displayTitle)}" src="${dataUrl}" /></div>`;
  }
  const exported = exportSurfaceContent(surface, renderedSvg);
  return `<pre class="code-body">${escapeHtml(exported.text)}</pre>`;
}

/**
 * Builds a self-contained, print-friendly HTML report for a dashboard page.
 * All dynamic strings are escaped and SVG charts are embedded as inert images.
 */
export function buildDashboardHtmlReport(
  pageTitle: string,
  cards: Array<{ surface: Surface; displayTitle: string; renderedSvg?: string }>,
): string {
  const exportedAt = new Date().toLocaleString();
  const sections = cards
    .map(
      ({ surface, displayTitle, renderedSvg }) => `
    <article class="card">
      <header class="card-head">
        <h2>${escapeHtml(displayTitle)}</h2>
        <span class="kind">${escapeHtml(surface.kind)}</span>
      </header>
      <div class="card-body">${renderCardBodyHtml(surface, displayTitle, renderedSvg)}</div>
    </article>`,
    )
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(pageTitle)} — Metamong Report</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; padding: 24px; background: #f8fafc; color: #0f172a; }
  header.report-head { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid #cbd5e1; padding-bottom: 12px; margin-bottom: 20px; }
  header.report-head h1 { margin: 0; font-size: 20px; }
  header.report-head time { font-size: 12px; color: #64748b; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 16px; }
  .card { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden; break-inside: avoid; }
  .card-head { display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; border-bottom: 1px solid #e2e8f0; background: #f1f5f9; }
  .card-head h2 { margin: 0; font-size: 14px; }
  .kind { font-size: 11px; color: #475569; text-transform: uppercase; }
  .card-body { padding: 14px; overflow-x: auto; }
  .code-body { margin: 0; white-space: pre-wrap; word-break: break-word; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.5; }
  .chart-wrap .chart-img { max-width: 100%; height: auto; display: block; }
  @media print { body { background: #fff; padding: 0; } .grid { display: block; } .card { margin-bottom: 16px; } }
</style>
</head>
<body>
  <header class="report-head">
    <h1>${escapeHtml(pageTitle)}</h1>
    <time>${escapeHtml(exportedAt)}</time>
  </header>
  <main class="grid">
${sections}
  </main>
</body>
</html>`;
}
