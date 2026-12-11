import { msg } from "@lit/localize";
import { LitElement, css, html } from "lit";

export class MetamongShortcutsModal extends LitElement {
  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  override render() {
    const groups = [
      {
        title: msg("Navigation"),
        items: [
          { keys: "⌘K", desc: msg("Open command palette") },
          { keys: "⌘N", desc: msg("New session") },
          { keys: "⌘B", desc: msg("Toggle sessions sidebar") },
          { keys: "⌘⇧B", desc: msg("Toggle chat panel") },
          { keys: "⌘⇧F", desc: msg("Toggle dashboard focus mode") },
          { keys: "⌘,", desc: msg("Open settings") },
          { keys: "⌘/", desc: msg("Show keyboard shortcuts") },
        ],
      },
      {
        title: msg("Chat & Prompts"),
        items: [
          { keys: "⌘L", desc: msg("Focus chat input") },
          { keys: "⌘F", desc: msg("Find in chat") },
          { keys: "↑ / ↓", desc: msg("Browse prompt history") },
          { keys: "Enter", desc: msg("Send message") },
          { keys: "⇧Enter", desc: msg("Insert new line") },
          { keys: "⌘. / Esc", desc: msg("Stop current response") },
        ],
      },
    ];

    return html`
      <div
        class="backdrop"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.close();
        }}
      >
        <div class="dialog" role="dialog" aria-modal="true" aria-label=${msg("Keyboard shortcuts")}>
          <header class="head">
            <h2>${msg("Keyboard shortcuts")}</h2>
            <button
              type="button"
              class="close-btn"
              aria-label=${msg("Close")}
              @click=${() => this.close()}
            >
              ×
            </button>
          </header>
          <div class="body">
            ${groups.map(
              (g) => html`
                <section class="group">
                  <h3>${g.title}</h3>
                  <ul>
                    ${g.items.map(
                      (item) => html`
                        <li>
                          <span>${item.desc}</span>
                          <kbd>${item.keys}</kbd>
                        </li>
                      `,
                    )}
                  </ul>
                </section>
              `,
            )}
          </div>
        </div>
      </div>
    `;
  }

  static override styles = css`
    .backdrop {
      position: fixed;
      inset: 0;
      z-index: 60;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(0, 0, 0, 0.5);
    }
    .dialog {
      width: min(480px, calc(100vw - 32px));
      max-height: 80vh;
      overflow: auto;
      border-radius: 12px;
      border: 1px solid var(--mm-border-strong);
      background: var(--mm-surface);
      box-shadow: 0 20px 56px rgba(0, 0, 0, 0.45);
    }
    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 16px;
      border-bottom: 1px solid var(--mm-border);
    }
    h2 {
      margin: 0;
      font-size: 14px;
    }
    .close-btn {
      border: 0;
      background: transparent;
      color: var(--mm-muted);
      font-size: 18px;
      cursor: pointer;
    }
    .body {
      padding: 14px 16px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .group h3 {
      margin: 0 0 8px;
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--mm-muted);
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    li {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 12.5px;
    }
    kbd {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      padding: 2px 6px;
      border-radius: 4px;
      border: 1px solid var(--mm-border-strong);
      background: var(--mm-raised);
      color: var(--mm-text);
    }
  `;
}

customElements.define("metamong-shortcuts-modal", MetamongShortcutsModal);
