import type { Surface } from "./wails";

export interface ExportedContent {
  text: string;
  ext: string;
  mime: string;
  filename: string;
}

/** Builds a filesystem-safe filename from a title/fallback and extension. */
export function safeFilename(title: string | undefined, id: string, ext: string): string {
  const base = (title || id || "card")
    .toLowerCase()
    .replace(/[^a-z0-9가-힣_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return `${base || "card"}.${ext}`;
}

function csvCell(value: unknown): string {
  let str: string;
  if (value === null || value === undefined) {
    str = "";
  } else if (typeof value === "object") {
    str = JSON.stringify(value);
  } else {
    str = String(value);
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function exportDataTable(payload: Record<string, unknown>): string {
  const rawCols = Array.isArray(payload.columns) ? payload.columns : [];
  const rawRows = Array.isArray(payload.rows) ? payload.rows : [];
  const cols = rawCols.map((c) => {
    if (typeof c === "string") return { key: c, label: c };
    if (c && typeof c === "object") {
      const obj = c as Record<string, unknown>;
      const key = typeof obj.key === "string" ? obj.key : String(obj.id ?? obj.label ?? "");
      const label = typeof obj.label === "string" ? obj.label : key;
      return { key, label };
    }
    return { key: "", label: "" };
  });

  if (
    cols.length === 0 &&
    rawRows.length > 0 &&
    typeof rawRows[0] === "object" &&
    rawRows[0] !== null
  ) {
    for (const key of Object.keys(rawRows[0] as Record<string, unknown>)) {
      cols.push({ key, label: key });
    }
  }

  const lines: string[] = [];
  if (cols.length > 0) {
    lines.push(cols.map((c) => csvCell(c.label)).join(","));
  }
  for (const row of rawRows) {
    if (Array.isArray(row)) {
      lines.push(row.map((cell) => csvCell(cell)).join(","));
    } else if (row && typeof row === "object") {
      const rec = row as Record<string, unknown>;
      lines.push(cols.map((c) => csvCell(rec[c.key])).join(","));
    }
  }
  return lines.join("\n");
}

function exportLogs(payload: Record<string, unknown>): string {
  const entries = Array.isArray(payload.entries)
    ? payload.entries
    : Array.isArray(payload.lines)
      ? payload.lines
      : [];
  return entries
    .map((entry) => {
      if (typeof entry === "string") return entry;
      if (entry && typeof entry === "object") {
        const rec = entry as Record<string, unknown>;
        const ts = typeof rec.timestamp === "string" ? rec.timestamp : "";
        const lvl = typeof rec.level === "string" ? `[${rec.level}]` : "";
        const msg =
          typeof rec.message === "string"
            ? rec.message
            : typeof rec.text === "string"
              ? rec.text
              : JSON.stringify(rec);
        return [ts, lvl, msg].filter(Boolean).join(" ");
      }
      return String(entry);
    })
    .join("\n");
}

/**
 * Extracts a human-shareable representation of a surface card.
 * If `renderedSvg` is supplied for a `vega-lite` card, exports SVG directly.
 */
export function exportSurfaceContent(surface: Surface, renderedSvg?: string): ExportedContent {
  const payload =
    surface.payload && typeof surface.payload === "object" && !Array.isArray(surface.payload)
      ? (surface.payload as Record<string, unknown>)
      : undefined;

  if (surface.kind === "vega-lite" && renderedSvg && renderedSvg.trim().startsWith("<svg")) {
    return {
      text: renderedSvg,
      ext: "svg",
      mime: "image/svg+xml;charset=utf-8",
      filename: safeFilename(surface.title, surface.id, "svg"),
    };
  }

  if (surface.kind === "table" && payload) {
    return {
      text: exportDataTable(payload),
      ext: "csv",
      mime: "text/csv;charset=utf-8",
      filename: safeFilename(surface.title, surface.id, "csv"),
    };
  }

  if (surface.kind === "markdown" && payload) {
    const md =
      typeof payload.content === "string"
        ? payload.content
        : typeof payload.markdown === "string"
          ? payload.markdown
          : JSON.stringify(surface.payload, null, 2);
    return {
      text: md,
      ext: "md",
      mime: "text/markdown;charset=utf-8",
      filename: safeFilename(surface.title, surface.id, "md"),
    };
  }

  if (surface.kind === "mermaid" && payload) {
    const code =
      typeof payload.code === "string"
        ? payload.code
        : typeof payload.diagram === "string"
          ? payload.diagram
          : JSON.stringify(surface.payload, null, 2);
    return {
      text: code,
      ext: "mmd",
      mime: "text/plain;charset=utf-8",
      filename: safeFilename(surface.title, surface.id, "mmd"),
    };
  }

  if (surface.kind === "logs" && payload) {
    return {
      text: exportLogs(payload),
      ext: "log",
      mime: "text/plain;charset=utf-8",
      filename: safeFilename(surface.title, surface.id, "log"),
    };
  }

  if (surface.kind === "diff" && payload) {
    const text =
      typeof payload.diff === "string"
        ? payload.diff
        : typeof payload.unified === "string"
          ? payload.unified
          : JSON.stringify(surface.payload, null, 2);
    return {
      text,
      ext: "diff",
      mime: "text/plain;charset=utf-8",
      filename: safeFilename(surface.title, surface.id, "diff"),
    };
  }

  return {
    text: JSON.stringify(surface.payload, null, 2),
    ext: "json",
    mime: "application/json;charset=utf-8",
    filename: safeFilename(surface.title, surface.id, "json"),
  };
}

/** Triggers a browser file download for an exported surface. */
export function downloadExportedContent(exported: ExportedContent): void {
  const blob = new Blob([exported.text], { type: exported.mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = exported.filename;
  a.style.display = "none";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Formats a compact card reference tag to attach to chat prompts. */
export function formatCardReference(surface: Surface, displayTitle?: string): string {
  const title = (displayTitle || surface.title || surface.id).replace(/[\r\n|[\]]/g, " ").trim();
  const parts = [`Card: ${title}`, `id=${surface.id}`, `kind=${surface.kind}`];
  if (surface.page) parts.push(`page=${surface.page}`);
  return `[${parts.join(" | ")}]`;
}
