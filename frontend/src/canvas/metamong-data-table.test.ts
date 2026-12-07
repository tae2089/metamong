import { afterEach, describe, expect, it, vi } from "vitest";
import { MetamongDataTable, rowsToCsv } from "./metamong-data-table";

describe("metamong-data-table", () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  async function mount(payload: unknown): Promise<MetamongDataTable> {
    const el = new MetamongDataTable();
    el.payload = payload;
    document.body.append(el);
    await el.updateComplete;
    return el;
  }

  it("renders explicit columns, formatted cells, and infers columns when omitted", async () => {
    const el = await mount({
      caption: "Service Latency",
      columns: [
        { key: "service", label: "Service" },
        { key: "rps", label: "RPS", format: "number" },
        { key: "errRate", label: "Error %", format: "percent" },
        { key: "status", label: "Status", format: "badge" },
      ],
      rows: [
        { service: "auth", rps: 12500, errRate: 0.25, status: "healthy" },
        { service: "billing", rps: 840, errRate: 1.5, status: "degraded" },
      ],
    });

    const headers = Array.from(el.shadowRoot?.querySelectorAll("thead th button") ?? []).map((b) =>
      b.textContent?.trim(),
    );
    expect(headers).toEqual(["Service", "RPS", "Error %", "Status"]);
    expect(el.shadowRoot?.querySelector(".dt-caption")?.textContent?.trim()).toBe(
      "Service Latency",
    );
    expect(el.shadowRoot?.querySelectorAll("tbody tr").length).toBe(2);
    expect(el.shadowRoot?.querySelector(".dt-badge")?.textContent?.trim()).toBe("healthy");
    expect(el.shadowRoot?.textContent).toContain("0.25%");

    // Inferred columns when columns is omitted
    const inferred = await mount({
      rows: [
        { id: 1, name: "Alpha" },
        { id: 2, name: "Beta", extra: "yes" },
      ],
    });
    const inferredHeaders = Array.from(
      inferred.shadowRoot?.querySelectorAll("thead th button") ?? [],
    ).map((b) => b.textContent?.trim());
    expect(inferredHeaders).toEqual(["id", "name", "extra"]);
    expect(inferred.shadowRoot?.querySelectorAll("tbody tr").length).toBe(2);
  });

  it("supports array-of-arrays rows", async () => {
    const el = await mount({
      rows: [
        ["Alice", 42],
        ["Bob", 17],
      ],
    });

    const headers = Array.from(el.shadowRoot?.querySelectorAll("thead th button") ?? []).map((b) =>
      b.textContent?.trim(),
    );
    expect(headers).toEqual(["Col 1", "Col 2"]);
    const cells = Array.from(el.shadowRoot?.querySelectorAll("tbody tr:first-child td") ?? []).map(
      (td) => td.textContent?.trim(),
    );
    expect(cells).toEqual(["Alice", "42"]);
  });

  it("filters rows via search input and updates count", async () => {
    const el = await mount({
      rows: [
        { name: "api-gateway", region: "us-east" },
        { name: "auth-service", region: "eu-west" },
        { name: "worker-queue", region: "us-east" },
      ],
    });

    const search = el.shadowRoot?.querySelector('input[type="search"]') as HTMLInputElement;
    expect(search).toBeTruthy();
    search.value = "us-east";
    search.dispatchEvent(new Event("input"));
    await el.updateComplete;

    expect(el.shadowRoot?.querySelectorAll("tbody tr").length).toBe(2);
    expect(el.shadowRoot?.querySelector(".dt-count")?.textContent).toContain("2 / 3");
  });

  it("sorts numeric and string columns asc -> desc -> reset", async () => {
    const el = await mount({
      columns: [
        { key: "name", label: "Name" },
        { key: "latency", label: "Latency" },
      ],
      rows: [
        { name: "Charlie", latency: 100 },
        { name: "Alice", latency: 20 },
        { name: "Bob", latency: 5 },
      ],
    });

    const latencyBtn = el.shadowRoot?.querySelectorAll("thead th button")[1] as HTMLButtonElement;
    // Click 1: ascending numeric (5, 20, 100)
    latencyBtn.click();
    await el.updateComplete;
    let th = el.shadowRoot?.querySelectorAll("thead th")[1];
    expect(th?.getAttribute("aria-sort")).toBe("ascending");
    let firstCol = Array.from(el.shadowRoot?.querySelectorAll("tbody tr td:first-child") ?? []).map(
      (td) => td.textContent?.trim(),
    );
    expect(firstCol).toEqual(["Bob", "Alice", "Charlie"]);

    // Click 2: descending numeric (100, 20, 5)
    latencyBtn.click();
    await el.updateComplete;
    th = el.shadowRoot?.querySelectorAll("thead th")[1];
    expect(th?.getAttribute("aria-sort")).toBe("descending");
    firstCol = Array.from(el.shadowRoot?.querySelectorAll("tbody tr td:first-child") ?? []).map(
      (td) => td.textContent?.trim(),
    );
    expect(firstCol).toEqual(["Charlie", "Alice", "Bob"]);

    // Click 3: reset to original order
    latencyBtn.click();
    await el.updateComplete;
    th = el.shadowRoot?.querySelectorAll("thead th")[1];
    expect(th?.getAttribute("aria-sort")).toBe("none");
    firstCol = Array.from(el.shadowRoot?.querySelectorAll("tbody tr td:first-child") ?? []).map(
      (td) => td.textContent?.trim(),
    );
    expect(firstCol).toEqual(["Charlie", "Alice", "Bob"]);
  });

  it("paginates when rows exceed pageSize and navigates pages", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({
      id: i + 1,
      item: `Item ${i + 1}`,
    }));
    const el = await mount({ pageSize: 10, rows });

    expect(el.shadowRoot?.querySelectorAll("tbody tr").length).toBe(10);
    const nextBtn = el.shadowRoot?.querySelector('[data-action="next-page"]') as HTMLButtonElement;
    expect(nextBtn.disabled).toBe(false);
    nextBtn.click();
    await el.updateComplete;

    expect(el.shadowRoot?.querySelector("tbody tr td:first-child")?.textContent?.trim()).toBe("11");
    nextBtn.click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelectorAll("tbody tr").length).toBe(5);
    expect(nextBtn.disabled).toBe(true);
  });

  it("copies RFC 4180 CSV to clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const el = await mount({
      columns: [
        { key: "name", label: "Name" },
        { key: "note", label: "Note" },
      ],
      rows: [{ name: 'Acme, "Inc"', note: "line1\nline2" }],
    });

    const copyBtn = el.shadowRoot?.querySelector('[data-action="copy-csv"]') as HTMLButtonElement;
    copyBtn.click();
    await el.updateComplete;

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith('Name,Note\r\n"Acme, ""Inc""","line1\nline2"');

    // Direct helper check
    expect(rowsToCsv([{ key: "a", label: "A" }], [{ a: "hello" }])).toBe("A\r\nhello");
  });

  it("toggles fullscreen expanded mode and closes on Escape", async () => {
    const el = await mount({ rows: [{ a: 1 }] });
    const expandBtn = el.shadowRoot?.querySelector('[data-action="expand"]') as HTMLButtonElement;
    expect(el.classList.contains("expanded")).toBe(false);

    expandBtn.click();
    await el.updateComplete;
    expect(el.classList.contains("expanded")).toBe(true);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await el.updateComplete;
    expect(el.classList.contains("expanded")).toBe(false);
  });

  it("handles empty rows and malformed payloads gracefully", async () => {
    const emptyEl = await mount({ columns: ["colA"], rows: [] });
    expect(emptyEl.shadowRoot?.querySelector(".dt-empty")).toBeTruthy();

    const badEl = await mount("not-an-object");
    expect(badEl.shadowRoot?.querySelector(".dt-empty")).toBeTruthy();
  });
});
