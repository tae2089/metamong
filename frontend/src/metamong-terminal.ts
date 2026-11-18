import { LitElement, css, html, unsafeCSS, type PropertyValues } from "lit";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
// Static vendor stylesheet shipped with xterm.js, not agent data. Shadow DOM
// blocks global CSS, so it is inlined into this component's styles.
import xtermCss from "@xterm/xterm/css/xterm.css?inline";
import { cssTokens } from "./styles";
import { onTerminalOutput, resizeTerminal, writeTerminal } from "./wails";

function decode(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/**
 * xterm.js view of one session's PTY. It receives output even while hidden so
 * nothing is missing when the tab is shown again (spec §4.7).
 */
export class MetamongTerminal extends LitElement {
  static override properties = {
    sessionId: { attribute: false },
    active: { type: Boolean },
    writeError: { state: true },
  };

  /** The session whose PTY this terminal shows. Set before connecting. */
  declare sessionId: string;
  /** True while the terminal is visible. Becoming active refits and focuses. */
  declare active: boolean;
  /** Why the last keystrokes did not reach the PTY; empty after a write succeeds. */
  declare writeError: string;

  private term?: Terminal;
  private fitAddon?: FitAddon;
  private observer?: ResizeObserver;
  private unsubscribe?: () => void;
  /** Output received before the terminal exists. */
  private pending: Uint8Array[] = [];
  /** The last size sent to the PTY, so an unchanged size is not sent again. */
  private sent = "";

  static override styles = [
    unsafeCSS(xtermCss),
    css`
      :host {
        display: block;
        min-height: 0;
        height: 100%;
        background: var(--mm-pane);
        position: relative;
      }
      .error {
        position: absolute;
        top: 4px;
        right: 4px;
        left: 4px;
        z-index: 10;
        margin: 0;
        padding: 6px 10px;
        background: var(--mm-danger-bg);
        color: var(--mm-danger);
        font-size: 12px;
      }
      .screen {
        height: 100%;
        padding: 4px;
        box-sizing: border-box;
      }
    `,
  ];

  constructor() {
    super();
    this.sessionId = "";
    this.active = false;
    this.writeError = "";
  }

  override connectedCallback() {
    super.connectedCallback();
    this.unsubscribe = onTerminalOutput((sessionId, data) => {
      if (sessionId === this.sessionId) this.write(decode(data));
    });
    // A reconnected element has rendered before, so firstUpdated will not run.
    if (this.hasUpdated) this.open();
  }

  override disconnectedCallback() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.observer?.disconnect();
    this.observer = undefined;
    this.term?.dispose();
    this.term = undefined;
    this.fitAddon = undefined;
    this.sent = "";
    super.disconnectedCallback();
  }

  override firstUpdated() {
    this.open();
  }

  override updated(changed: PropertyValues<this>) {
    if (changed.has("active") && this.active) {
      this.fit();
      this.term?.focus();
    }
  }

  private open() {
    const screen = this.renderRoot.querySelector<HTMLElement>(".screen");
    if (!screen || this.term) return;
    const token = cssTokens(this);
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      theme: {
        background: token("--mm-pane"),
        foreground: token("--mm-text"),
        cursor: token("--mm-accent"),
        selectionBackground: token("--mm-accent-soft"),
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(screen);
    term.onData((data) => {
      writeTerminal(this.sessionId, data).then(
        () => (this.writeError = ""),
        (err: unknown) => (this.writeError = err instanceof Error ? err.message : String(err)),
      );
    });
    this.term = term;
    this.fitAddon = fitAddon;
    for (const chunk of this.pending) term.write(chunk);
    this.pending = [];
    this.observer = new ResizeObserver(() => this.fit());
    this.observer.observe(screen);
    this.fit();
    if (this.active) term.focus();
  }

  private write(chunk: Uint8Array) {
    if (this.term) this.term.write(chunk);
    else this.pending.push(chunk);
  }

  private fit() {
    const screen = this.renderRoot.querySelector<HTMLElement>(".screen");
    // A hidden terminal has no size; fitting it would shrink the PTY to nothing.
    if (!this.term || !this.fitAddon || !screen?.clientWidth || !screen.clientHeight) return;
    this.fitAddon.fit();
    const { cols, rows } = this.term;
    const size = `${cols}x${rows}`;
    if (size === this.sent) return;
    this.sent = size;
    resizeTerminal(this.sessionId, cols, rows).catch((err: unknown) => {
      // Send again on the next fit.
      if (this.sent === size) this.sent = "";
      console.warn("terminal resize failed", err);
    });
  }

  override render() {
    return html`${
        this.writeError
          ? html`<p class="error" role="alert">입력을 보내지 못했습니다: ${this.writeError}</p>`
          : null
      }
      <div class="screen"></div>`;
  }
}

customElements.define("metamong-terminal", MetamongTerminal);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-terminal": MetamongTerminal;
  }
}
