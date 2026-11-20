import { msg } from "@lit/localize";
import { LitElement, css, html } from "lit";
import { controls } from "./styles";
import { checkCanvasAPI, registerCanvasAPI } from "./wails";
import { errorText } from "./errors";

export class MetamongAPISettings extends LitElement {
  static override styles = [
    controls,
    css`
      dialog {
        width: min(28rem, 85vw);
        max-height: 85vh;
        color: var(--mm-text);
        background: var(--mm-surface);
        border: 1px solid var(--mm-border-strong);
        border-radius: var(--mm-radius);
      }
      dialog::backdrop {
        background: rgb(0 0 0 / 55%);
      }
      form,
      label {
        display: grid;
        gap: 6px;
      }
      form + form {
        margin-top: 16px;
      }
      input,
      textarea {
        font: inherit;
        color: inherit;
        background: var(--mm-pane);
        border: 1px solid var(--mm-border-strong);
        border-radius: 4px;
        padding: 5px 8px;
      }
      header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 12px;
      }
      h2 {
        margin: 0;
        font-size: 16px;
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

  open() {
    this.renderRoot.querySelector("dialog")?.showModal();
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
    return html`<dialog aria-labelledby="api-settings-title">
      <header>
        <h2 id="api-settings-title">${msg("Canvas API settings")}</h2>
        <form method="dialog">
          <button type="submit" aria-label=${msg("Close API settings")}>×</button>
        </form>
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
          <textarea name="arguments" required rows="2">{} </textarea>
        </label>
        <button type="submit" class="outline" ?disabled=${this.pending}>
          ${msg("Check connection")}
        </button>
      </form>
      ${this.pending ? html`<p role="status">${msg("Working…")}</p>` : null}
      ${this.message ? html`<p role=${this.failed ? "alert" : "status"}>${this.message}</p>` : null}
    </dialog>`;
  }
}

customElements.define("metamong-api-settings", MetamongAPISettings);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-api-settings": MetamongAPISettings;
  }
}
