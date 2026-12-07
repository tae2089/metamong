import { LitElement, css, html, type PropertyValues } from "lit";
import { HeightResizerController, heightResizerStyles } from "../components/height-resizer";

export interface CustomModPayload {
  mod_id: string;
  code_hash: string;
  html: string;
  data?: unknown;
}

const SANDBOX_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';";

export function buildSandboxedDocument(userHTML: string, initialData: unknown): string {
  const safeInitial = JSON.stringify(initialData ?? null).replace(/</g, "\\u003c");
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}" />
<style>
  html, body { margin: 0; padding: 10px; background: transparent; color: #e8eaed; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 13px; box-sizing: border-box; }
</style>
<script>
(function() {
  var latest = ${safeInitial};
  var listeners = [];
  window.metamong = Object.freeze({
    getData: function() { return latest; },
    onData: function(cb) {
      if (typeof cb !== "function") return function() {};
      listeners.push(cb);
      try { cb(latest); } catch (e) {}
      return function() {
        var idx = listeners.indexOf(cb);
        if (idx >= 0) listeners.splice(idx, 1);
      };
    }
  });
  window.addEventListener("message", function(ev) {
    if (ev.data && ev.data.type === "metamong:data") {
      latest = ev.data.data;
      for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](latest); } catch (e) {}
      }
    }
  });
})();
</script>
</head>
<body>
${userHTML}
</body>
</html>`;
}

/**
 * Renders an approved Custom Mod inside a strictly isolated iframe
 * (`sandbox="allow-scripts"`, no `allow-same-origin`, `connect-src 'none'`).
 * When only `data` changes (same `code_hash`), pushes updates via postMessage
 * without reloading the iframe.
 */
export class MetamongCustomMod extends LitElement {
  static override properties = {
    payload: { attribute: false },
    srcdoc: { state: true },
  };

  declare payload?: CustomModPayload;
  declare private srcdoc: string;

  private lastHash = "";
  private resizer = new HeightResizerController(this, {
    initialHeight: 320,
    min: 140,
    measure: () => this.shadowRoot?.querySelector("iframe")?.clientHeight ?? 320,
  });

  constructor() {
    super();
    this.srcdoc = "";
  }

  protected override willUpdate(changed: PropertyValues): void {
    if (!changed.has("payload") || !this.payload) return;
    const { code_hash, html: userHTML, data } = this.payload;
    if (code_hash !== this.lastHash) {
      this.lastHash = code_hash;
      this.srcdoc = buildSandboxedDocument(userHTML ?? "", data);
    }
  }

  protected override updated(changed: PropertyValues): void {
    if (!changed.has("payload") || !this.payload) return;
    const iframe = this.renderRoot.querySelector("iframe");
    if (iframe?.contentWindow && this.payload.code_hash === this.lastHash) {
      iframe.contentWindow.postMessage({ type: "metamong:data", data: this.payload.data }, "*");
    }
  }

  override render() {
    if (!this.payload) return html``;
    return html`
      <div class="cm-wrap">
        <iframe
          class=${this.resizer.resizing ? "resizing" : ""}
          style=${this.resizer.bodyStyle()}
          title=${this.payload.mod_id || "Custom Mod"}
          sandbox="allow-scripts"
          referrerpolicy="no-referrer"
          .srcdoc=${this.srcdoc}
        ></iframe>
        ${this.resizer.render()}
      </div>
    `;
  }

  static override styles = [
    heightResizerStyles,
    css`
      :host {
        display: block;
        width: 100%;
      }
      .cm-wrap {
        display: flex;
        flex-direction: column;
        border: 1px solid var(--mm-border, #2a303b);
        border-radius: 8px;
        overflow: hidden;
      }
      iframe {
        width: 100%;
        height: 320px;
        min-height: 140px;
        border: 0;
        background: transparent;
        display: block;
      }
      iframe.resizing {
        pointer-events: none;
      }
    `,
  ];
}

customElements.define("metamong-custom-mod", MetamongCustomMod);
