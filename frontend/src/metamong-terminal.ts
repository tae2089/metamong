import { LitElement, css, html, unsafeCSS, type PropertyValues } from "lit";
import { styleMap } from "lit/directives/style-map.js";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
// Static vendor stylesheet shipped with xterm.js, not agent data. Shadow DOM
// blocks global CSS, so it is inlined into this component's styles.
import xtermCss from "@xterm/xterm/css/xterm.css?inline";
import { composeHangul } from "./hangul";
import { cssTokens } from "./styles";
import { onTerminalOutput, resizeTerminal, writeTerminal } from "./wails";

/** A Hangul syllable drawn over the terminal's cursor cell while it is typed. */
interface Preedit {
  text: string;
  /** Offsets from the host's top left corner, in pixels. */
  left: number;
  top: number;
  /** The size of one cell, in pixels. */
  width: number;
  height: number;
  /** The terminal's font family. */
  font: string;
}

/** The terminal's font size, in pixels. */
const fontSize = 13;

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
    preedit: { state: true },
  };

  /** The session whose PTY this terminal shows. Set before connecting. */
  declare sessionId: string;
  /** True while the terminal is visible. Becoming active refits and focuses. */
  declare active: boolean;
  /** Why the last keystrokes did not reach the PTY; empty after a write succeeds. */
  declare writeError: string;
  /** The Hangul syllable being typed and where its cursor cell is, or undefined. */
  declare preedit: Preedit | undefined;

  private term?: Terminal;
  private fitAddon?: FitAddon;
  private observer?: ResizeObserver;
  private unsubscribe?: () => void;
  private stopHangul?: () => void;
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
      .preedit {
        position: absolute;
        z-index: 5;
        white-space: nowrap;
        background: var(--mm-pane);
        color: var(--mm-text);
        text-decoration: underline;
        pointer-events: none;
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
    this.preedit = undefined;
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
    this.stopHangul?.();
    this.stopHangul = undefined;
    this.preedit = undefined;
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
      fontSize,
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
    this.stopHangul = composeHangul(screen, {
      send: (text) => term.input(text),
      show: (text) => this.showPreedit(text),
    });
    // Output, a resize or a scroll moves the cursor cell; keep the preview on it.
    term.onRender(() => {
      if (this.preedit) this.showPreedit(this.preedit.text);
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

  /**
   * Draws text over the cursor cell. xterm.js only draws text it is sent, so
   * the Hangul syllable held back from it is drawn here until it is sent.
   */
  private showPreedit(text: string | undefined) {
    const cells = this.renderRoot.querySelector<HTMLElement>(".xterm-screen");
    if (text === undefined || !this.term || !cells) {
      this.preedit = undefined;
      return;
    }
    const { cols, rows, buffer } = this.term;
    const width = cells.clientWidth / cols;
    const height = cells.clientHeight / rows;
    const box = cells.getBoundingClientRect();
    const host = this.getBoundingClientRect();
    const row = buffer.active.cursorY + buffer.active.baseY - buffer.active.viewportY;
    this.preedit = {
      text,
      left: box.left - host.left + buffer.active.cursorX * width,
      top: box.top - host.top + row * height,
      width,
      height,
      font: this.term.options.fontFamily ?? "monospace",
    };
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
      <div class="screen"></div>
      ${
        this.preedit
          ? html`<span
              class="preedit"
              style=${styleMap({
                left: `${this.preedit.left}px`,
                top: `${this.preedit.top}px`,
                // A Hangul syllable takes two cells.
                minWidth: `${2 * this.preedit.width}px`,
                height: `${this.preedit.height}px`,
                lineHeight: `${this.preedit.height}px`,
                fontSize: `${fontSize}px`,
                fontFamily: this.preedit.font,
              })}
              >${this.preedit.text}</span
            >`
          : null
      }`;
  }
}

customElements.define("metamong-terminal", MetamongTerminal);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-terminal": MetamongTerminal;
  }
}
