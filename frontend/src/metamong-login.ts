import { msg } from "@lit/localize";
import { LitElement, css, html } from "lit";
import { errorText } from "./errors";
import { controls } from "./styles";
import {
  cancelLogin,
  onLoginChanged,
  openURL,
  startLogin,
  submitLoginCode,
  type LoginChange,
} from "./wails";

type Step = "start" | "waiting" | "failed";

/**
 * The Claude login card (spec §4.2.1). It starts "claude auth login" through
 * the backend, follows login:changed, and passes a code the login page shows.
 * It fires `login-done` (bubbling, composed) when the login finishes.
 */
export class MetamongLogin extends LitElement {
  static override properties = {
    step: { state: true },
    url: { state: true },
    code: { state: true },
    error: { state: true },
    sending: { state: true },
  };

  declare step: Step;
  declare url: string;
  declare code: string;
  declare error: string;
  declare sending: boolean;

  private unsubscribe?: () => void;

  static override styles = [
    controls,
    css`
      :host {
        display: block;
        max-width: 420px;
        margin: 48px auto;
        padding: 20px 22px;
        color: var(--mm-text);
        background: var(--mm-surface);
        border: 1px solid var(--mm-border-strong);
        border-radius: var(--mm-radius);
      }
      h2 {
        margin: 0 0 8px;
        font-size: 15px;
      }
      p {
        margin: 0 0 12px;
        color: var(--mm-muted);
        line-height: 1.5;
      }
      form {
        display: flex;
        gap: 6px;
        margin-bottom: 12px;
      }
      input {
        flex: 1;
        min-width: 0;
        padding: 5px 8px;
        color: var(--mm-text);
        background: var(--mm-bg);
        border: 1px solid var(--mm-border);
        border-radius: var(--mm-radius);
        font: inherit;
      }
      .actions {
        display: flex;
        gap: 8px;
      }
      .error {
        color: var(--mm-danger);
      }
    `,
  ];

  constructor() {
    super();
    this.step = "start";
    this.url = "";
    this.code = "";
    this.error = "";
    this.sending = false;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.unsubscribe = onLoginChanged((c) => this.apply(c));
  }

  override disconnectedCallback() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    super.disconnectedCallback();
  }

  private apply(c: LoginChange) {
    switch (c.state) {
      case "waiting":
        if (this.step !== "waiting") this.code = "";
        this.step = "waiting";
        if (c.url) this.url = c.url;
        return;
      case "done":
        this.dispatchEvent(new CustomEvent("login-done", { bubbles: true, composed: true }));
        return;
      case "failed":
        this.step = "failed";
        this.url = "";
        return;
      case "cancelled":
        this.step = "start";
        this.url = "";
        return;
    }
  }

  private async start() {
    this.error = "";
    try {
      await startLogin();
    } catch (err) {
      this.error = errorText(err);
    }
  }

  private async send(e: Event) {
    e.preventDefault();
    const code = this.code.trim();
    if (!code || this.sending) return;
    this.error = "";
    this.sending = true;
    try {
      await submitLoginCode(code);
    } catch (err) {
      this.error = errorText(err);
    } finally {
      this.sending = false;
    }
  }

  private async cancel() {
    try {
      await cancelLogin();
    } catch (err) {
      this.error = errorText(err);
    }
  }

  private async openPage() {
    try {
      await openURL(this.url);
    } catch (err) {
      this.error = errorText(err);
    }
  }

  override render() {
    const error = this.error ? html`<p class="error" role="alert">${this.error}</p>` : null;
    if (this.step === "waiting") {
      return html`
        <h2>${msg("Log in to Claude")}</h2>
        <p>${msg("Finish logging in in your browser.")}</p>
        <p>${msg("If the page shows a code, paste it here.")}</p>
        <form @submit=${this.send}>
          <input
            aria-label=${msg("Login code")}
            autocomplete="off"
            spellcheck="false"
            .value=${this.code}
            @input=${(e: Event) => (this.code = (e.target as HTMLInputElement).value)}
          />
          <button type="submit" ?disabled=${this.sending}>${msg("Send code")}</button>
        </form>
        ${error}
        <div class="actions">
          ${
            this.url
              ? html`<button type="button" class="outline" @click=${this.openPage}>
                  ${msg("Open the login page")}
                </button>`
              : null
          }
          <button type="button" class="outline" @click=${this.cancel}>${msg("Cancel")}</button>
        </div>
      `;
    }
    if (this.step === "failed") {
      return html`
        <h2>${msg("Log in to Claude")}</h2>
        <p class="error">${msg("Could not finish the login.")}</p>
        ${error}
        <div class="actions">
          <button type="button" @click=${this.start}>${msg("Try again")}</button>
        </div>
      `;
    }
    return html`
      <h2>${msg("Log in to Claude")}</h2>
      <p>${msg("Metamong uses your Claude Code login. Log in once to start sessions.")}</p>
      ${error}
      <div class="actions">
        <button type="button" @click=${this.start}>${msg("Log in to Claude")}</button>
      </div>
    `;
  }
}

customElements.define("metamong-login", MetamongLogin);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-login": MetamongLogin;
  }
}
