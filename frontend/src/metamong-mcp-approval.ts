import { msg } from "@lit/localize";
import { LitElement, css, html } from "lit";
import { errorText } from "./errors";
import { controls } from "./styles";
import { decideMCPServer, pendingMCPServers } from "./wails";

/**
 * The .mcp.json server approval card (spec §4.2.2). It lists the servers
 * without a decision and stores the user's choice for each. It fires
 * `mcp-approval-done` (bubbling, composed) when no server is left.
 */
export class MetamongMCPApproval extends LitElement {
  static override properties = {
    servers: { state: true },
    busy: { state: true },
    error: { state: true },
    loaded: { state: true },
  };

  declare servers: string[];
  declare busy: string;
  declare error: string;
  declare loaded: boolean;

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
      ul {
        margin: 0 0 12px;
        padding: 0;
        list-style: none;
      }
      li {
        display: flex;
        gap: 8px;
        align-items: center;
        padding: 6px 0;
        border-top: 1px solid var(--mm-border);
      }
      .name {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
        font-family: var(--mm-mono, monospace);
      }
      .error {
        color: var(--mm-danger);
      }
    `,
  ];

  constructor() {
    super();
    this.servers = [];
    this.busy = "";
    this.error = "";
    this.loaded = false;
  }

  override connectedCallback() {
    super.connectedCallback();
    void this.load();
  }

  private async load() {
    try {
      this.servers = await pendingMCPServers();
    } catch (err) {
      this.error = errorText(err);
    }
    this.loaded = true;
    if (this.servers.length === 0 && !this.error) this.done();
  }

  private done() {
    this.dispatchEvent(new CustomEvent("mcp-approval-done", { bubbles: true, composed: true }));
  }

  private async decide(name: string, enabled: boolean) {
    if (this.busy) return;
    this.busy = name;
    this.error = "";
    try {
      await decideMCPServer(name, enabled);
      this.servers = this.servers.filter((s) => s !== name);
      if (this.servers.length === 0) this.done();
    } catch (err) {
      this.error = errorText(err);
      // The config may have changed under the card; show what is pending now.
      await this.load();
    } finally {
      this.busy = "";
    }
  }

  override render() {
    return html`
      <h2>${msg("New MCP servers")}</h2>
      <p>
        ${msg(
          "The work folder's .mcp.json adds these MCP servers. Allow only servers you trust. Claude can run them.",
        )}
      </p>
      <ul>
        ${this.servers.map(
          (name) =>
            html`<li>
              <span class="name">${name}</span>
              <button
                type="button"
                ?disabled=${this.busy !== ""}
                @click=${() => this.decide(name, true)}
              >
                ${msg("Allow")}
              </button>
              <button
                type="button"
                class="outline"
                ?disabled=${this.busy !== ""}
                @click=${() => this.decide(name, false)}
              >
                ${msg("Don't allow")}
              </button>
            </li>`,
        )}
      </ul>
      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : null}
    `;
  }
}

customElements.define("metamong-mcp-approval", MetamongMCPApproval);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-mcp-approval": MetamongMCPApproval;
  }
}
