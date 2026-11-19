import { LitElement, css, html } from "lit";
import { repeat } from "lit/directives/repeat.js";
import "./metamong-surface-card";
import {
  listSurfaces,
  onInputClosed,
  onSurfaceChanged,
  type InputClose,
  type Surface,
} from "./wails";

type LoadState = "loading" | "ready" | "error";

/**
 * Keeps the newer of two versions of the same surface. At the same revision
 * an ended form wins over a waiting copy (spec §5.2).
 */
function newer(a: Surface, b: Surface | undefined): Surface {
  if (b === undefined || b.revision < a.revision) return a;
  if (b.revision > a.revision) return b;
  return a.input === "waiting" && b.input !== undefined && b.input !== "waiting" ? b : a;
}

/**
 * Card list of one session. Same id updates in place, new id appends, matching the Go store.
 * Events and the initial list can arrive in any order, so each card keeps the
 * surface with the highest revision. An input:closed may also arrive before
 * the form it ends, so the canvas remembers each close and applies it to a
 * waiting form of the same revision.
 */
export class MetamongCanvas extends LitElement {
  static override properties = {
    sessionId: { attribute: false },
    surfaces: { state: true },
    loadState: { state: true },
  };

  /** The session whose surfaces this canvas shows. Set before connecting. */
  declare sessionId: string;
  declare surfaces: Surface[];
  declare loadState: LoadState;
  private unsubscribe?: () => void;
  private unsubscribeClosed?: () => void;
  /** The last input:closed per surface id. */
  private closes = new Map<string, InputClose>();

  static override styles = css`
    :host {
      display: grid;
      /* An auto column grows to the widest card, which then overflows the
         canvas; cards stay at the canvas width and scroll inside instead. */
      grid-template-columns: minmax(0, 1fr);
      gap: 12px;
      padding: 16px;
      align-content: start;
    }
    .empty {
      color: var(--mm-muted);
    }
    .error {
      color: var(--mm-danger);
    }
  `;

  constructor() {
    super();
    this.sessionId = "";
    this.surfaces = [];
    this.loadState = "loading";
  }

  override connectedCallback() {
    super.connectedCallback();
    // Subscribe before loading so a change during the load is not lost.
    this.unsubscribe = onSurfaceChanged((sessionId, s) => {
      if (sessionId === this.sessionId) this.apply(s);
    });
    this.unsubscribeClosed = onInputClosed((sessionId, c) => {
      if (sessionId === this.sessionId) this.close(c);
    });
    void this.load();
  }

  override disconnectedCallback() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.unsubscribeClosed?.();
    this.unsubscribeClosed = undefined;
    super.disconnectedCallback();
  }

  private async load() {
    let list: Surface[];
    try {
      list = await listSurfaces(this.sessionId);
    } catch {
      if (!this.isConnected) return;
      // Events still apply; the message tells the user earlier cards may be missing.
      this.loadState = "error";
      return;
    }
    // A closed tab no longer shows this canvas.
    if (!this.isConnected) return;
    // The list keeps store order. Surfaces that only arrived by event go after it.
    const seen = new Map(this.surfaces.map((s) => [s.id, s]));
    const ids = new Set(list.map((s) => s.id));
    this.surfaces = [
      ...list.map((s) => newer(this.ended(s), seen.get(s.id))),
      ...this.surfaces.filter((s) => !ids.has(s.id)),
    ];
    this.loadState = "ready";
  }

  private apply(received: Surface) {
    const s = this.ended(received);
    const i = this.surfaces.findIndex((x) => x.id === s.id);
    if (i === -1) {
      this.surfaces = [...this.surfaces, s];
    } else if (newer(this.surfaces[i], s) === s) {
      this.surfaces = this.surfaces.with(i, s);
    }
  }

  private close(c: InputClose) {
    this.closes.set(c.surface_id, c);
    const i = this.surfaces.findIndex((x) => x.id === c.surface_id);
    if (i === -1) return;
    const s = this.ended(this.surfaces[i]);
    if (s !== this.surfaces[i]) this.surfaces = this.surfaces.with(i, s);
  }

  /** Applies a remembered close to a waiting form of the same revision. */
  private ended(s: Surface): Surface {
    const c = this.closes.get(s.id);
    if (s.input !== "waiting" || c === undefined || c.revision !== s.revision) return s;
    return { ...s, input: c.status };
  }

  override render() {
    return html`
      ${this.renderStatus()}
      ${repeat(
        this.surfaces,
        (s) => s.id,
        (s) =>
          html`<metamong-surface-card
            .sessionId=${this.sessionId}
            .surface=${s}
          ></metamong-surface-card>`,
      )}
    `;
  }

  private renderStatus() {
    if (this.loadState === "error") {
      return html`<p class="error">Could not load surfaces. Earlier cards may be missing.</p>`;
    }
    if (this.surfaces.length > 0) {
      return null;
    }
    if (this.loadState === "loading") {
      return html`<p class="empty">Loading…</p>`;
    }
    return html`<p class="empty">No surfaces yet.</p>`;
  }
}

customElements.define("metamong-canvas", MetamongCanvas);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-canvas": MetamongCanvas;
  }
}
