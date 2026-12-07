import { afterEach, describe, expect, it } from "vitest";
import { MetamongCustomMod, buildSandboxedDocument } from "./metamong-custom-mod";

describe("metamong-custom-mod", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("renders inside an isolated sandbox iframe without allow-same-origin", async () => {
    const el = new MetamongCustomMod();
    el.payload = {
      mod_id: "kanban",
      code_hash: "abc123",
      html: "<div id='app'>Hi</div>",
      data: { count: 3 },
    };
    document.body.append(el);
    await el.updateComplete;

    const iframe = el.shadowRoot?.querySelector("iframe");
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute("sandbox")).toBe("allow-scripts");
    expect(iframe?.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(iframe?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(iframe?.srcdoc).toContain("connect-src 'none'");
    expect(iframe?.srcdoc).toContain("<div id='app'>Hi</div>");
  });

  it("escapes script-closing sequences in initial data", () => {
    const doc = buildSandboxedDocument("<div>ok</div>", { x: "</script><img src=x>" });
    expect(doc).not.toContain("</script><img");
    expect(doc).toContain("\\u003c/script>");
  });
});
