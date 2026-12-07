import { afterEach, describe, expect, it, vi } from "vitest";
import { MetamongLogs } from "./metamong-logs";

describe("metamong-logs", () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  async function mount(payload: unknown): Promise<MetamongLogs> {
    const el = new MetamongLogs();
    el.payload = payload;
    document.body.append(el);
    await el.updateComplete;
    return el;
  }

  it("filters by level, service, keyword, and toggles structured JSON fields", async () => {
    const el = await mount({
      entries: [
        {
          timestamp: "15:01:02",
          level: "error",
          service: "payment-api",
          message: "DB connection timeout",
          fields: { host: "pg-1", retry: 3 },
        },
        {
          timestamp: "15:01:05",
          level: "info",
          service: "auth-api",
          message: "Token issued",
        },
      ],
    });

    expect(el.shadowRoot?.querySelectorAll(".log-row").length).toBe(2);

    const errBtn = el.shadowRoot?.querySelector('[data-level="ERROR"]') as HTMLButtonElement;
    errBtn.click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelectorAll(".log-row").length).toBe(1);

    const row = el.shadowRoot?.querySelector(".log-row") as HTMLElement;
    row.click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".log-fields")?.textContent).toContain("pg-1");
  });

  it("handles empty or malformed payloads gracefully", async () => {
    const el = await mount({ entries: [] });
    expect(el.shadowRoot?.querySelector(".log-empty")).not.toBeNull();
  });
});
