import { msg, str } from "@lit/localize";
import { LitElement, css, html, unsafeCSS, type PropertyValues } from "lit";
import { styleMap } from "lit/directives/style-map.js";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { Terminal } from "@xterm/xterm";
// Static vendor stylesheet shipped with xterm.js, not agent data. Shadow DOM
// blocks global CSS, so it is inlined into this component's styles.
import xtermCss from "@xterm/xterm/css/xterm.css?inline";
import { composeHangul } from "./hangul";
import { cssTokens } from "./styles";
import { onTerminalOutput, resizeTerminal, terminalOutput, writeTerminal } from "./wails";
import { errorText } from "./errors";
import "./metamong-find-bar";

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
    restoreFailed: { state: true },
    preedit: { state: true },
    searchOpen: { state: true },
    searchCount: { state: true },
    searchIndex: { state: true },
  };

  /** The session whose PTY this terminal shows. Set before connecting. */
  declare sessionId: string;
  /** True while the terminal is visible. Becoming active refits and focuses. */
  declare active: boolean;
  /** Why the last keystrokes did not reach the PTY; empty after a write succeeds. */
  declare writeError: string;
  /** True when earlier output could not be read; new output still appears. */
  declare restoreFailed: boolean;
  /** The Hangul syllable being typed and where its cursor cell is, or undefined. */
  declare preedit: Preedit | undefined;

  private term?: Terminal;
  private fitAddon?: FitAddon;
  private searchAddon?: SearchAddon;
  private searchOptions?: ISearchOptions;
  private search = "";
  declare private searchOpen: boolean;
  declare private searchCount: number;
  declare private searchIndex: number;
  private observer?: ResizeObserver;
  private unsubscribe?: () => void;
  private stopHangul?: () => void;
  /** Output received while attaching to an existing stream. */
  private pending: { chunk: Uint8Array; end: number }[] | undefined = [];
  private streamEnd = 0;
  private outputVersion = 0;
  private parsedVersion = 0;
  private lastOutputAt = Number.NEGATIVE_INFINITY;
  private readyAfterOutput = false;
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
      metamong-find-bar {
        position: absolute;
        top: 8px;
        right: 20px;
        z-index: 10;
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
    this.searchOpen = false;
    this.searchCount = 0;
    this.searchIndex = -1;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.unsubscribe = onTerminalOutput((sessionId, data, end) => {
      if (sessionId !== this.sessionId) return;
      const chunk = decode(data);
      if (this.pending) this.pending.push({ chunk, end });
      else this.writeOutput(chunk, end);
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
    this.searchAddon = undefined;
    this.searchOpen = false;
    this.sent = "";
    this.readyAfterOutput = false;
    this.pending = [];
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
      // The search addon draws its highlights with the decoration API.
      allowProposedApi: true,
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
    const searchAddon = new SearchAddon();
    term.loadAddon(searchAddon);
    searchAddon.onDidChangeResults(({ resultIndex, resultCount }) => {
      this.searchCount = resultCount;
      this.searchIndex = resultIndex;
    });
    // Decoration colors must be #RRGGBB, so the theme tokens are read here.
    // The fallbacks repeat the default tokens in public/style.css and only
    // apply when a token is missing or not in that form.
    const color = (name: string, fallback: string) => {
      const value = token(name);
      return value && /^#[0-9a-f]{6}$/iu.test(value) ? value : fallback;
    };
    this.searchOptions = {
      decorations: {
        matchBackground: color("--mm-warn-bg", "#3d3223"),
        matchBorder: color("--mm-warn", "#e0b45f"),
        matchOverviewRuler: color("--mm-warn", "#e0b45f"),
        activeMatchBackground: color("--mm-accent-soft", "#1d2a44"),
        activeMatchBorder: color("--mm-accent", "#4c8dff"),
        activeMatchColorOverviewRuler: color("--mm-accent", "#4c8dff"),
      },
    };
    term.open(screen);
    term.onData((data) => {
      if (this.pending) return;
      this.readyAfterOutput = false;
      writeTerminal(this.sessionId, data).then(
        () => (this.writeError = ""),
        (err: unknown) => (this.writeError = errorText(err)),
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
    this.searchAddon = searchAddon;
    this.observer = new ResizeObserver(() => this.fit());
    this.observer.observe(screen);
    this.fit();
    if (this.active) term.focus();
    void this.restoreOutput(term);
  }

  private async restoreOutput(term: Terminal) {
    this.streamEnd = 0;
    this.restoreFailed = false;
    try {
      const snapshot = await terminalOutput(this.sessionId);
      if (this.term !== term) return;
      this.streamEnd = snapshot.end;
      if (snapshot.data) {
        const chunk = decode(snapshot.data);
        await new Promise<void>((resolve) => this.write(chunk, resolve));
      }
    } catch (error) {
      console.warn("terminal output could not be restored", error);
      if (this.term === term) this.restoreFailed = true;
    }
    if (this.term !== term) return;
    const pending = this.pending ?? [];
    this.pending = undefined;
    for (const { chunk, end } of pending) this.writeOutput(chunk, end);
  }

  private writeOutput(chunk: Uint8Array, end: number) {
    if (end <= this.streamEnd) return;
    const overlap = Math.max(0, this.streamEnd + chunk.length - end);
    this.streamEnd = end;
    this.write(chunk.subarray(overlap));
  }

  private write(chunk: Uint8Array, complete?: () => void) {
    const term = this.term;
    if (!term) return;
    const version = ++this.outputVersion;
    this.readyAfterOutput = false;
    term.write(chunk, () => {
      if (this.term !== term) return;
      this.parsedVersion = version;
      this.lastOutputAt = performance.now();
      this.readyAfterOutput = true;
      complete?.();
    });
  }

  /** In the live experiment, accept only a recently parsed, empty Claude composer on screen. */
  claimClaudePrompt(): boolean {
    const term = this.term;
    if (
      !term ||
      this.pending ||
      this.preedit ||
      !this.readyAfterOutput ||
      this.parsedVersion !== this.outputVersion ||
      performance.now() - this.lastOutputAt < 120 ||
      !term.modes.bracketedPasteMode
    )
      return false;
    const buffer = term.buffer.active;
    if (buffer.viewportY !== buffer.baseY || buffer.cursorX !== 2) return false;
    const row = buffer.baseY + buffer.cursorY;
    const line = (index: number) => buffer.getLine(index)?.translateToString(true).trimEnd() ?? "";
    if (line(row) !== "❯" || !/^─{8,}$/u.test(line(row - 1)) || !/^─{8,}$/u.test(line(row + 1))) {
      return false;
    }
    this.readyAfterOutput = false;
    return true;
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
    // A previous paint describes the composer at the old PTY size.
    this.outputVersion++;
    this.readyAfterOutput = false;
    resizeTerminal(this.sessionId, cols, rows).catch((err: unknown) => {
      // Send again on the next fit.
      if (this.sent === size) this.sent = "";
      console.warn("terminal resize failed", err);
    });
  }

  /** Opens the search bar, or selects its query when it is already open (spec §4.6). */
  openSearch() {
    this.searchOpen = true;
    // Closing cleared the highlights; show them again for the kept query.
    if (this.search.trim())
      this.searchAddon?.findNext(this.search, { ...this.searchOptions, incremental: true });
    void this.updateComplete.then(() =>
      this.renderRoot.querySelector("metamong-find-bar")?.focusInput(),
    );
  }

  private setSearch(query: string) {
    this.search = query;
    if (query.trim()) {
      this.searchAddon?.findNext(query, { ...this.searchOptions, incremental: true });
    } else {
      this.searchAddon?.clearDecorations();
      this.term?.clearSelection();
      this.searchCount = 0;
      this.searchIndex = -1;
    }
  }

  private stepSearch(offset: number) {
    if (!this.search.trim()) return;
    if (offset < 0) this.searchAddon?.findPrevious(this.search, this.searchOptions);
    else this.searchAddon?.findNext(this.search, this.searchOptions);
  }

  private closeSearch = () => {
    this.searchOpen = false;
    this.searchAddon?.clearDecorations();
    this.term?.clearSelection();
    this.term?.focus();
  };

  override render() {
    return html`${
        this.searchOpen
          ? html`<metamong-find-bar
              label=${msg("Terminal search")}
              inputLabel=${msg("Terminal search text")}
              .query=${this.search}
              .count=${this.searchCount}
              .index=${this.searchIndex}
              @find-query=${(event: CustomEvent<string>) => this.setSearch(event.detail)}
              @find-step=${(event: CustomEvent<number>) => this.stepSearch(event.detail)}
              @find-close=${this.closeSearch}
            ></metamong-find-bar>`
          : null
      }${
        this.writeError
          ? html`<p class="error" role="alert">
              ${msg(str`Could not send the input: ${this.writeError}`)}
            </p>`
          : this.restoreFailed
            ? html`<p class="error" role="status">
                ${msg("Could not load the earlier terminal output. Showing new output from here.")}
              </p>`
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
