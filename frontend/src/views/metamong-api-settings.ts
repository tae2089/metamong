import { msg } from "@lit/localize";
import { LitElement, css, html } from "lit";
import { controls } from "../lib/styles";
import { checkCanvasAPI, registerCanvasAPI } from "../lib/wails";
import { errorText } from "../lib/errors";

export class MetamongAPISettings extends LitElement {
  static override styles = [
    controls,
    css`
      :host {
        display: block;
      }
      .panel {
        padding: 16px 18px;
        color: var(--mm-text);
      }
      form,
      label {
        display: grid;
        gap: 6px;
      }
      form + form {
        margin-top: 16px;
        padding-top: 14px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
      }
      input,
      textarea {
        font: inherit;
        color: inherit;
        background: var(--mm-pane);
        border: 1px solid var(--mm-border-strong);
        border-radius: 6px;
        padding: 6px 8px;
      }
      header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 12px;
      }
      h2 {
        margin: 0;
        font-size: 15px;
      }
      .close-btn {
        padding: 2px 8px;
        font-size: 16px;
        line-height: 1;
      }
      [role="alert"] {
        color: var(--mm-danger);
      }
    `,
  ];

  static override properties = {
    pending: { state: true },
    message: { state: true },
    failed: { state: true },
  };

  declare pending: boolean;
  declare message: string;
  declare failed: boolean;

  constructor() {
    super();
    this.pending = false;
    this.message = "";
    this.failed = false;
  }

  private handleClose() {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private async submit(event: SubmitEvent, check: boolean) {
    event.preventDefault();
    if (this.pending || !(event.currentTarget instanceof HTMLFormElement)) return;
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get("name") ?? "").trim();
    this.pending = true;
    this.message = "";
    this.failed = false;
    try {
      if (check) {
        const args: unknown = JSON.parse(String(fields.get("arguments") ?? ""));
        if (!args || typeof args !== "object" || Array.isArray(args)) {
          throw new Error(msg("The test arguments must be a JSON object."));
        }
        await checkCanvasAPI(name, args as Record<string, unknown>);
        this.message = msg("Checked the connection and the response shape.");
      } else {
        const endpoint = String(fields.get("url") ?? "").trim();
        const query = String(fields.get("query") ?? "")
          .split(",")
          .map((key) => key.trim())
          .filter(Boolean);
        await registerCanvasAPI(name, endpoint, query, String(fields.get("schema") ?? ""));
        this.message = msg("Registered the API operation.");
      }
    } catch (error) {
      this.failed = true;
      this.message =
        error instanceof SyntaxError
          ? msg("The test arguments JSON is not valid.")
          : errorText(error, msg("Could not process the API settings."));
    } finally {
      this.pending = false;
    }
  }

  override render() {
    return html`<div class="panel" role="dialog" aria-labelledby="api-settings-title">
      <header>
        <h2 id="api-settings-title">${msg("Canvas API settings")}</h2>
        <button
          type="button"
          class="close-btn"
          aria-label=${msg("Close API settings")}
          @click=${this.handleClose}
        >
          ×
        </button>
      </header>
      <form @submit=${(event: SubmitEvent) => this.submit(event, false)}>
        <label>${msg("Name")} <input name="name" required placeholder="orders.getDetail" /></label>
        <label>GET URL <input name="url" type="url" required /></label>
        <label
          >${msg("Query keys (comma-separated)")} <input name="query" placeholder="orderId"
        /></label>
        <label
          >${msg("Response JSON Schema")} <textarea name="schema" required rows="3"></textarea>
        </label>
        <button type="submit" class="outline" ?disabled=${this.pending}>
          ${msg("Register API")}
        </button>
      </form>
      <form @submit=${(event: SubmitEvent) => this.submit(event, true)}>
        <label>${msg("Operation to test")} <input name="name" required /></label>
        <label
          >${msg("Test arguments (JSON)")}
          <textarea name="arguments" required rows="2">{}</textarea>
        </label>
        <button type="submit" class="outline" ?disabled=${this.pending}>
          ${msg("Check connection")}
        </button>
      </form>
      ${this.pending ? html`<p role="status">${msg("Working…")}</p>` : null}
      ${this.message ? html`<p role=${this.failed ? "alert" : "status"}>${this.message}</p>` : null}
    </div>`;
  }
}

customElements.define("metamong-api-settings", MetamongAPISettings);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-api-settings": MetamongAPISettings;
  }
}
