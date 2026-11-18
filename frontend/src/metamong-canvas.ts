import { LitElement, css, html } from "lit";
import { repeat } from "lit/directives/repeat.js";
import "./metamong-surface-card";
import { listSurfaces, onSurfaceChanged, type Surface } from "./wails";

type LoadState = "loading" | "ready" | "error";

/** Keeps the newer of two versions of the same surface. */
function newer(a: Surface, b: Surface | undefined): Surface {
  return b !== undefined && b.revision > a.revision ? b : a;
}

/**
 * Card list of one session. Same id updates in place, new id appends, matching the Go store.
 * Events and the initial list can arrive in any order, so each card keeps the
 * surface with the highest revision.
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

  static override styles = css`
    :host {
      display: grid;
      gap: 12px;
      padding: 16px;
      align-content: start;
    }
    .empty {
      opacity: 0.6;
    }
    .error {
      color: #ff8a8a;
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
    void this.load();
  }

  override disconnectedCallback() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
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
      ...list.map((s) => newer(s, seen.get(s.id))),
      ...this.surfaces.filter((s) => !ids.has(s.id)),
    ];
    this.loadState = "ready";
  }

  private apply(s: Surface) {
    const i = this.surfaces.findIndex((x) => x.id === s.id);
    if (i === -1) {
      this.surfaces = [...this.surfaces, s];
    } else if (s.revision > this.surfaces[i].revision) {
      this.surfaces = this.surfaces.with(i, s);
    }
  }

  override render() {
    return html`
      ${this.renderStatus()}
      ${repeat(
        this.surfaces,
        (s) => s.id,
        (s) => html`<metamong-surface-card .surface=${s}></metamong-surface-card>`,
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
