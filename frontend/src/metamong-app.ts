import { LitElement, css, html } from "lit";
import "./metamong-canvas";

/** Layout shell: terminal on the left (planned), canvas on the right. */
export class MetamongApp extends LitElement {
  static override styles = css`
    :host {
      display: grid;
      grid-template-columns: 1fr 1fr;
      height: 100vh;
    }
    .terminal {
      border-right: 1px solid #2a2d3a;
      padding: 16px;
      opacity: 0.6;
    }
    metamong-canvas {
      overflow-y: auto;
    }
  `;

  override render() {
    return html`
      <section class="terminal">Terminal (planned)</section>
      <metamong-canvas></metamong-canvas>
    `;
  }
}

customElements.define("metamong-app", MetamongApp);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-app": MetamongApp;
  }
}
