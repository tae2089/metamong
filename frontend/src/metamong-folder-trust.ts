import { msg } from "@lit/localize";
import { LitElement, css, html } from "lit";
import { errorText } from "./errors";
import { controls } from "./styles";
import { trustWorkFolder } from "./wails";

/**
 * The work folder trust card (spec §4.2.3). It tells what Claude can do in
 * the work folder and records the user's trust. It fires `folder-trust-done`
 * (bubbling, composed) when the trust is recorded.
 */
export class MetamongFolderTrust extends LitElement {
  static override properties = {
    busy: { state: true },
    error: { state: true },
  };

  declare busy: boolean;
  declare error: string;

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
      code {
        font-family: var(--mm-mono, monospace);
      }
      .error {
        color: var(--mm-danger);
      }
    `,
  ];

  constructor() {
    super();
    this.busy = false;
    this.error = "";
  }

  private async trust() {
    if (this.busy) return;
    this.busy = true;
    this.error = "";
    try {
      await trustWorkFolder();
      this.dispatchEvent(new CustomEvent("folder-trust-done", { bubbles: true, composed: true }));
    } catch (err) {
      this.error = errorText(err);
    } finally {
      this.busy = false;
    }
  }

  override render() {
    return html`
      <h2>${msg("Trust the work folder")}</h2>
      <p><code>~/.metamong</code></p>
      <p>${msg("Claude can read and edit files and run commands in this folder.")}</p>
      <button type="button" ?disabled=${this.busy} @click=${this.trust}>${msg("Trust")}</button>
      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : null}
    `;
  }
}

customElements.define("metamong-folder-trust", MetamongFolderTrust);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-folder-trust": MetamongFolderTrust;
  }
}
