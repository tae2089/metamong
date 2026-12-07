import { msg, str } from "@lit/localize";
import { LitElement, css, html, type PropertyValues } from "lit";
import { HeightResizerController, heightResizerStyles } from "../components/height-resizer";

export type TableAlign = "left" | "center" | "right";
export type TableFormat = "text" | "number" | "currency" | "percent" | "badge";
export type SortDirection = "asc" | "desc";

export interface TableColumn {
  key: string;
  label: string;
  align?: TableAlign;
  format?: TableFormat;
}

export interface NormalizedTable {
  columns: TableColumn[];
  rows: Record<string, unknown>[];
  caption?: string;
  pageSize?: number;
  defaultSort?: { key: string; dir: SortDirection };
  valid: boolean;
}

const DEFAULT_PAGE_SIZE = 20;
const VALID_ALIGN = new Set<string>(["left", "center", "right"]);
const VALID_FORMAT = new Set<string>(["text", "number", "currency", "percent", "badge"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function normalizeColumnSpec(raw: unknown, index: number): TableColumn | null {
  if (typeof raw === "string" && raw.length > 0) {
    return { key: raw, label: raw };
  }
  if (!isRecord(raw)) return null;
  const key = typeof raw.key === "string" && raw.key.length > 0 ? raw.key : `col_${index + 1}`;
  const label = typeof raw.label === "string" && raw.label.length > 0 ? raw.label : key;
  const align =
    typeof raw.align === "string" && VALID_ALIGN.has(raw.align)
      ? (raw.align as TableAlign)
      : undefined;
  const format =
    typeof raw.format === "string" && VALID_FORMAT.has(raw.format)
      ? (raw.format as TableFormat)
      : undefined;
  return { key, label, align, format };
}

function inferColumnsFromRows(rawRows: unknown[]): TableColumn[] {
  const seen = new Set<string>();
  const cols: TableColumn[] = [];
  let maxArrayLen = 0;

  for (const row of rawRows) {
    if (isRecord(row)) {
      for (const key of Object.keys(row)) {
        if (!seen.has(key)) {
          seen.add(key);
          cols.push({ key, label: key });
        }
      }
    } else if (Array.isArray(row)) {
      maxArrayLen = Math.max(maxArrayLen, row.length);
    }
  }

  for (let i = 0; i < maxArrayLen; i++) {
    const key = `col_${i + 1}`;
    if (!seen.has(key)) {
      seen.add(key);
      cols.push({ key, label: `Col ${i + 1}` });
    }
  }
  return cols;
}

function normalizeRow(raw: unknown, columns: TableColumn[]): Record<string, unknown> | null {
  if (isRecord(raw)) return raw;
  if (!Array.isArray(raw)) return null;
  const rec: Record<string, unknown> = {};
  for (let i = 0; i < columns.length; i++) {
    rec[columns[i].key] = raw[i];
  }
  return rec;
}

/** Normalizes an untrusted table payload into typed columns and object rows. */
export function normalizeTablePayload(raw: unknown): NormalizedTable {
  if (!isRecord(raw) || !Array.isArray(raw.rows)) {
    return { columns: [], rows: [], valid: false };
  }
  const explicitCols: TableColumn[] = [];
  if (Array.isArray(raw.columns)) {
    for (let i = 0; i < raw.columns.length; i++) {
      const col = normalizeColumnSpec(raw.columns[i], i);
      if (col) explicitCols.push(col);
    }
  }
  const columns = explicitCols.length > 0 ? explicitCols : inferColumnsFromRows(raw.rows);
  const rows: Record<string, unknown>[] = [];
  for (const r of raw.rows) {
    const row = normalizeRow(r, columns);
    if (row) rows.push(row);
  }
  const caption =
    typeof raw.caption === "string" && raw.caption.trim().length > 0
      ? raw.caption.trim()
      : undefined;
  const pageSize =
    typeof raw.pageSize === "number" && Number.isInteger(raw.pageSize) && raw.pageSize >= 0
      ? raw.pageSize
      : undefined;

  let defaultSort: { key: string; dir: SortDirection } | undefined;
  if (isRecord(raw.defaultSort) && typeof raw.defaultSort.key === "string") {
    defaultSort = {
      key: raw.defaultSort.key,
      dir: raw.defaultSort.dir === "desc" ? "desc" : "asc",
    };
  }
  return { columns, rows, caption, pageSize, defaultSort, valid: true };
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function formatCell(value: unknown, format?: TableFormat): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number" && Number.isFinite(value)) {
    if (format === "percent") return `${value}%`;
    if (format === "currency") return `$${value.toLocaleString()}`;
    if (format === "number") return value.toLocaleString();
    return String(value);
  }
  return cellText(value);
}

function parseNumeric(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function compareValues(a: unknown, b: unknown, dir: SortDirection): number {
  const aMissing = a === null || a === undefined || a === "";
  const bMissing = b === null || b === undefined || b === "";
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;

  const numA = parseNumeric(a);
  const numB = parseNumeric(b);
  let cmp: number;
  if (numA !== null && numB !== null) {
    cmp = numA - numB;
  } else {
    cmp = cellText(a).localeCompare(cellText(b), undefined, {
      numeric: true,
      sensitivity: "base",
    });
  }
  return dir === "asc" ? cmp : -cmp;
}

function escapeCsvCell(text: string): string {
  if (/[",\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

/** Converts columns and rows into an RFC 4180 CSV string. */
export function rowsToCsv(columns: TableColumn[], rows: Record<string, unknown>[]): string {
  const lines: string[] = [columns.map((c) => escapeCsvCell(c.label)).join(",")];
  for (const row of rows) {
    lines.push(columns.map((c) => escapeCsvCell(cellText(row[c.key]))).join(","));
  }
  return lines.join("\r\n");
}

/** Interactive sortable, searchable, paginated data table for kind "table" cards. */
export class MetamongDataTable extends LitElement {
  static override properties = {
    payload: { attribute: false },
    searchQuery: { state: true },
    sortKey: { state: true },
    sortDir: { state: true },
    page: { state: true },
    pageSize: { state: true },
    copied: { state: true },
    expanded: { state: true },
  };

  declare payload: unknown;
  declare private searchQuery: string;
  declare private sortKey: string;
  declare private sortDir: SortDirection | "";
  declare private page: number;
  declare private pageSize: number;
  declare private copied: boolean;
  declare private expanded: boolean;

  private table: NormalizedTable = { columns: [], rows: [], valid: false };
  private copyTimer: number | undefined;
  private resizer = new HeightResizerController(this, {
    measure: () => this.shadowRoot?.querySelector(".dt-wrap")?.clientHeight ?? 320,
  });

  constructor() {
    super();
    this.searchQuery = "";
    this.sortKey = "";
    this.sortDir = "";
    this.page = 1;
    this.pageSize = DEFAULT_PAGE_SIZE;
    this.copied = false;
    this.expanded = false;
  }

  static override styles = [
    heightResizerStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        border: 1px solid var(--mm-border, #2a303b);
        border-radius: 8px;
        background: var(--mm-bg, #0d1016);
        overflow: hidden;
        font-size: 12px;
      }
      :host(.expanded) {
        position: fixed;
        inset: 16px;
        z-index: 9999;
        border-radius: 12px;
        box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
      }
      .dt-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        background: var(--mm-panel, #131720);
        border-bottom: 1px solid var(--mm-border, #2a303b);
      }
      .dt-caption {
        font-weight: 600;
        color: var(--mm-text, #e8eaed);
        margin-right: 4px;
      }
      .dt-search {
        flex: 1 1 140px;
        min-width: 110px;
        max-width: 260px;
        padding: 4px 8px;
        border-radius: 6px;
        border: 1px solid var(--mm-border, #2a303b);
        background: var(--mm-bg, #0d1016);
        color: var(--mm-text, #e8eaed);
        font-size: 12px;
        outline: none;
      }
      .dt-search:focus {
        border-color: var(--mm-accent, #60a5fa);
      }
      .dt-spacer {
        flex: 1 1 auto;
      }
      .dt-count {
        color: var(--mm-muted, #9aa0a6);
        font-size: 11px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .dt-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 4px 8px;
        border-radius: 6px;
        border: 1px solid var(--mm-border, #2a303b);
        background: transparent;
        color: var(--mm-text, #e8eaed);
        font-size: 11px;
        cursor: pointer;
      }
      .dt-btn:hover:not(:disabled) {
        background: rgba(255, 255, 255, 0.08);
      }
      .dt-btn:disabled {
        opacity: 0.4;
        cursor: default;
      }
      .dt-wrap {
        overflow: auto;
        max-height: 420px;
      }
      :host(.expanded) .dt-wrap {
        max-height: none;
        flex: 1 1 auto;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        text-align: left;
      }
      thead th {
        position: sticky;
        top: 0;
        z-index: 1;
        background: var(--mm-panel, #131720);
        border-bottom: 1px solid var(--mm-border, #2a303b);
        padding: 0;
        white-space: nowrap;
      }
      .dt-sort-btn {
        width: 100%;
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 7px 10px;
        border: 0;
        background: transparent;
        color: var(--mm-text, #e8eaed);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        text-align: inherit;
      }
      .dt-sort-btn:hover {
        background: rgba(255, 255, 255, 0.05);
      }
      th[data-align="right"] .dt-sort-btn {
        justify-content: flex-end;
      }
      th[data-align="center"] .dt-sort-btn {
        justify-content: center;
      }
      .dt-sort-ind {
        color: var(--mm-muted, #9aa0a6);
        font-size: 10px;
      }
      tbody td {
        padding: 6px 10px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.05);
        color: var(--mm-text, #e8eaed);
        vertical-align: middle;
        max-width: 340px;
        overflow-wrap: anywhere;
      }
      tbody tr:hover td {
        background: rgba(255, 255, 255, 0.03);
      }
      td[data-align="right"] {
        text-align: right;
        font-variant-numeric: tabular-nums;
      }
      td[data-align="center"] {
        text-align: center;
      }
      .dt-badge {
        display: inline-block;
        padding: 2px 7px;
        border-radius: 999px;
        background: rgba(96, 165, 250, 0.16);
        color: var(--mm-accent, #60a5fa);
        font-size: 11px;
        font-weight: 500;
        white-space: nowrap;
      }
      .dt-empty {
        margin: 0;
        padding: 24px 12px;
        text-align: center;
        color: var(--mm-muted, #9aa0a6);
      }
      .dt-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 8px;
        background: var(--mm-panel, #131720);
        border-top: 1px solid var(--mm-border, #2a303b);
        color: var(--mm-muted, #9aa0a6);
        font-size: 11px;
      }
      .dt-pager {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .dt-select {
        padding: 3px 6px;
        border-radius: 5px;
        border: 1px solid var(--mm-border, #2a303b);
        background: var(--mm-bg, #0d1016);
        color: var(--mm-text, #e8eaed);
        font-size: 11px;
      }
    `,
  ];

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.expanded) {
      this.expanded = false;
    }
  };

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("keydown", this.onKeyDown);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.onKeyDown);
    if (this.copyTimer !== undefined) {
      window.clearTimeout(this.copyTimer);
      this.copyTimer = undefined;
    }
  }

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("payload")) {
      this.table = normalizeTablePayload(this.payload);
      this.page = 1;
      this.pageSize = this.table.pageSize ?? DEFAULT_PAGE_SIZE;
      if (this.table.defaultSort) {
        this.sortKey = this.table.defaultSort.key;
        this.sortDir = this.table.defaultSort.dir;
      } else {
        this.sortKey = "";
        this.sortDir = "";
      }
    }
    if (changed.has("expanded")) {
      this.classList.toggle("expanded", this.expanded);
    }
  }

  private getFilteredAndSortedRows(): Record<string, unknown>[] {
    const query = this.searchQuery.trim().toLowerCase();
    const { columns, rows } = this.table;
    const filtered =
      query.length === 0
        ? rows
        : rows.filter((row) =>
            columns.some((col) => cellText(row[col.key]).toLowerCase().includes(query)),
          );

    if (!this.sortKey || !this.sortDir) return filtered;
    const key = this.sortKey;
    const dir = this.sortDir;
    return [...filtered].sort((a, b) => compareValues(a[key], b[key], dir));
  }

  private resolveAlign(col: TableColumn, rows: Record<string, unknown>[]): TableAlign {
    if (col.align) return col.align;
    if (col.format === "number" || col.format === "currency" || col.format === "percent") {
      return "right";
    }
    const sample = rows.find((r) => r[col.key] !== null && r[col.key] !== undefined);
    if (sample && typeof sample[col.key] === "number") return "right";
    return "left";
  }

  private onSearchInput(e: Event): void {
    this.searchQuery = (e.target as HTMLInputElement).value;
    this.page = 1;
  }

  private toggleSort(key: string): void {
    if (this.sortKey !== key) {
      this.sortKey = key;
      this.sortDir = "asc";
    } else if (this.sortDir === "asc") {
      this.sortDir = "desc";
    } else {
      this.sortKey = "";
      this.sortDir = "";
    }
    this.page = 1;
  }

  private async copyCsv(): Promise<void> {
    const rows = this.getFilteredAndSortedRows();
    const csv = rowsToCsv(this.table.columns, rows);
    try {
      await navigator.clipboard?.writeText(csv);
      this.copied = true;
      if (this.copyTimer !== undefined) window.clearTimeout(this.copyTimer);
      this.copyTimer = window.setTimeout(() => {
        this.copied = false;
      }, 1500);
    } catch {
      // Clipboard write may be unavailable in restricted contexts.
    }
  }

  private onPageSizeChange(e: Event): void {
    this.pageSize = Number((e.target as HTMLSelectElement).value);
    this.page = 1;
  }

  override render() {
    if (!this.table.valid) {
      return html`<p class="dt-empty">${msg("Invalid table payload.")}</p>`;
    }

    const total = this.table.rows.length;
    const processed = this.getFilteredAndSortedRows();
    const filteredTotal = processed.length;
    const effectiveSize = this.pageSize > 0 ? this.pageSize : Math.max(1, filteredTotal);
    const totalPages = Math.max(1, Math.ceil(filteredTotal / effectiveSize));
    const currentPage = Math.min(this.page, totalPages);
    const startIdx = (currentPage - 1) * effectiveSize;
    const visibleRows =
      this.pageSize > 0 ? processed.slice(startIdx, startIdx + effectiveSize) : processed;

    const countText =
      filteredTotal === total
        ? msg(str`${total} rows`)
        : msg(str`${filteredTotal} / ${total} rows`);

    return html`
      <div class="dt-toolbar">
        ${this.table.caption ? html`<span class="dt-caption">${this.table.caption}</span>` : null}
        <input
          class="dt-search"
          type="search"
          .value=${this.searchQuery}
          placeholder=${msg("Search rows…")}
          aria-label=${msg("Search rows")}
          @input=${this.onSearchInput}
        />
        <span class="dt-spacer"></span>
        <span class="dt-count">${countText}</span>
        <button
          type="button"
          class="dt-btn"
          data-action="copy-csv"
          ?disabled=${filteredTotal === 0}
          @click=${this.copyCsv}
        >
          ${this.copied ? msg("Copied") : msg("Copy CSV")}
        </button>
        <button
          type="button"
          class="dt-btn"
          data-action="expand"
          aria-pressed=${this.expanded}
          @click=${() => {
            this.expanded = !this.expanded;
          }}
        >
          ${this.expanded ? msg("Collapse") : msg("Expand")}
        </button>
      </div>
      ${
        visibleRows.length === 0
          ? html`<p class="dt-empty">${msg("No matching rows.")}</p>`
          : html`
              <div class="dt-wrap" style=${this.resizer.bodyStyle(this.expanded)}>
                <table>
                  <thead>
                    <tr>
                      ${this.table.columns.map((col) => {
                        const align = this.resolveAlign(col, this.table.rows);
                        const isSorted = this.sortKey === col.key && this.sortDir !== "";
                        const ariaSort = isSorted
                          ? this.sortDir === "asc"
                            ? "ascending"
                            : "descending"
                          : "none";
                        const indicator = isSorted ? (this.sortDir === "asc" ? "▲" : "▼") : "";
                        return html`
                          <th data-align=${align} aria-sort=${ariaSort}>
                            <button
                              type="button"
                              class="dt-sort-btn"
                              @click=${() => this.toggleSort(col.key)}
                            >
                              <span>${col.label}</span>
                              ${
                                indicator
                                  ? html`<span class="dt-sort-ind" aria-hidden="true"
                                      >${indicator}</span
                                    >`
                                  : null
                              }
                            </button>
                          </th>
                        `;
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    ${visibleRows.map(
                      (row) => html`
                        <tr>
                          ${this.table.columns.map((col) => {
                            const align = this.resolveAlign(col, this.table.rows);
                            const raw = row[col.key];
                            const formatted = formatCell(raw, col.format);
                            return html`
                              <td data-align=${align}>
                                ${
                                  col.format === "badge" && raw !== null && raw !== undefined
                                    ? html`<span class="dt-badge">${formatted}</span>`
                                    : formatted
                                }
                              </td>
                            `;
                          })}
                        </tr>
                      `,
                    )}
                  </tbody>
                </table>
              </div>
            `
      }
      ${
        total > 10
          ? html`
              <div class="dt-footer">
                <label>
                  ${msg("Rows per page")}
                  <select
                    class="dt-select"
                    .value=${String(this.pageSize)}
                    @change=${this.onPageSizeChange}
                  >
                    <option value="10">10</option>
                    <option value="20">20</option>
                    <option value="50">50</option>
                    <option value="0">${msg("All")}</option>
                  </select>
                </label>
                <div class="dt-pager">
                  <span>${msg(str`Page ${currentPage} / ${totalPages}`)}</span>
                  <button
                    type="button"
                    class="dt-btn"
                    data-action="prev-page"
                    ?disabled=${currentPage <= 1}
                    @click=${() => {
                      this.page = Math.max(1, currentPage - 1);
                    }}
                  >
                    ${msg("Prev")}
                  </button>
                  <button
                    type="button"
                    class="dt-btn"
                    data-action="next-page"
                    ?disabled=${currentPage >= totalPages}
                    @click=${() => {
                      this.page = Math.min(totalPages, currentPage + 1);
                    }}
                  >
                    ${msg("Next")}
                  </button>
                </div>
              </div>
            `
          : null
      }
      ${this.resizer.render(this.expanded)}
    `;
  }
}

customElements.define("metamong-data-table", MetamongDataTable);
