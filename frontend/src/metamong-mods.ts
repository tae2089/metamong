import { msg } from "@lit/localize";
import { LitElement, css, html, type PropertyValues } from "lit";
import { errorText } from "./errors";
import { controls } from "./styles";
import {
  approveAndEnableMod,
  deleteMod,
  listModOperations,
  listMods,
  onModChanged,
  promoteCardToMod,
  refreshModNow,
  setModEnabled,
  type ModStatusView,
} from "./wails";

export interface PromoteModTarget {
  sessionId: string;
  surfaceId: string;
  title: string;
}

function slugify(s: string): string {
  const out = s
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 48);
  return out || "mod_1";
}

export class MetamongMods extends LitElement {
  static override properties = {
    sessionId: { attribute: false },
    promoteTarget: { attribute: false },
    mods: { state: true },
    operations: { state: true },
    modId: { state: true },
    modTitle: { state: true },
    operation: { state: true },
    argsJson: { state: true },
    dataPath: { state: true },
    intervalSeconds: { state: true },
    saving: { state: true },
    error: { state: true },
  };

  declare sessionId: string;
  declare promoteTarget?: PromoteModTarget;

  declare private mods: ModStatusView[];
  declare private operations: string[];
  declare private modId: string;
  declare private modTitle: string;
  declare private operation: string;
  declare private argsJson: string;
  declare private dataPath: string;
  declare private intervalSeconds: number;
  declare private saving: boolean;
  declare private error: string;

  private offMod?: () => void;

  constructor() {
    super();
    this.sessionId = "";
    this.mods = [];
    this.operations = [];
    this.modId = "";
    this.modTitle = "";
    this.operation = "";
    this.argsJson = "{}";
    this.dataPath = "";
    this.intervalSeconds = 10;
    this.saving = false;
    this.error = "";
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.offMod = onModChanged((mods) => {
      this.mods = mods;
    });
    void this.load();
  }

  override disconnectedCallback(): void {
    this.offMod?.();
    super.disconnectedCallback();
  }

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("promoteTarget") && this.promoteTarget) {
      this.modId = slugify(this.promoteTarget.surfaceId);
      this.modTitle = this.promoteTarget.title || this.promoteTarget.surfaceId;
      this.error = "";
    }
  }

  private async load(): Promise<void> {
    try {
      const [mods, ops] = await Promise.all([listMods(), listModOperations()]);
      this.mods = mods;
      this.operations = ops;
      if (!this.operation && ops.length > 0) {
        this.operation = ops[0];
      }
    } catch (err) {
      this.error = errorText(err);
    }
  }

  private async handlePromote(e: Event): Promise<void> {
    e.preventDefault();
    if (!this.promoteTarget || this.saving) return;
    this.error = "";

    let parsedArgs: Record<string, unknown> = {};
    const rawArgs = this.argsJson.trim();
    if (rawArgs) {
      try {
        const parsed: unknown = JSON.parse(rawArgs);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          this.error = msg("Arguments must be a JSON object.");
          return;
        }
        parsedArgs = parsed as Record<string, unknown>;
      } catch {
        this.error = msg("Arguments must be valid JSON.");
        return;
      }
    }

    this.saving = true;
    try {
      await promoteCardToMod(
        this.promoteTarget.sessionId,
        this.promoteTarget.surfaceId,
        this.modId.trim(),
        this.modTitle.trim(),
        this.operation.trim(),
        parsedArgs,
        this.dataPath.trim(),
        Number(this.intervalSeconds) || 10,
      );
      this.promoteTarget = undefined;
      this.mods = await listMods();
    } catch (err) {
      this.error = errorText(err);
    } finally {
      this.saving = false;
    }
  }

  private async runAction(fn: () => Promise<void>): Promise<void> {
    this.error = "";
    try {
      await fn();
      this.mods = await listMods();
    } catch (err) {
      this.error = errorText(err);
    }
  }

  override render() {
    return html`
      <div class="mods-root">
        <header class="mods-header">
          <h2>${msg("Declarative Mods")}</h2>
          <button
            type="button"
            class="close-btn"
            @click=${() => this.dispatchEvent(new CustomEvent("close"))}
          >
            ×
          </button>
        </header>

        ${this.error ? html`<div class="err" role="alert">${this.error}</div>` : ""}
        ${
          this.promoteTarget
            ? html`
                <form class="promote-form" @submit=${this.handlePromote}>
                  <h3>${msg("Save card as Declarative Mod")}</h3>
                  <label>
                    <span>${msg("Mod ID")}</span>
                    <input
                      type="text"
                      required
                      .value=${this.modId}
                      @input=${(e: Event) => {
                        this.modId = (e.target as HTMLInputElement).value;
                      }}
                    />
                  </label>
                  <label>
                    <span>${msg("Title")}</span>
                    <input
                      type="text"
                      .value=${this.modTitle}
                      @input=${(e: Event) => {
                        this.modTitle = (e.target as HTMLInputElement).value;
                      }}
                    />
                  </label>
                  <label>
                    <span>${msg("Canvas API operation")}</span>
                    ${
                      this.operations.length > 0
                        ? html`
                            <select
                              .value=${this.operation}
                              @change=${(e: Event) => {
                                this.operation = (e.target as HTMLSelectElement).value;
                              }}
                            >
                              ${this.operations.map(
                                (op) => html`<option value=${op}>${op}</option>`,
                              )}
                            </select>
                          `
                        : html`
                            <input
                              type="text"
                              required
                              placeholder="e.g. sales.daily"
                              .value=${this.operation}
                              @input=${(e: Event) => {
                                this.operation = (e.target as HTMLInputElement).value;
                              }}
                            />
                          `
                    }
                  </label>
                  <label>
                    <span>${msg("Arguments (JSON)")}</span>
                    <input
                      type="text"
                      .value=${this.argsJson}
                      @input=${(e: Event) => {
                        this.argsJson = (e.target as HTMLInputElement).value;
                      }}
                    />
                  </label>
                  <label>
                    <span>${msg("Data path (optional)")}</span>
                    <input
                      type="text"
                      placeholder="/mod/data or items"
                      .value=${this.dataPath}
                      @input=${(e: Event) => {
                        this.dataPath = (e.target as HTMLInputElement).value;
                      }}
                    />
                  </label>
                  <label>
                    <span>${msg("Refresh interval (seconds, 1–3600)")}</span>
                    <input
                      type="number"
                      min="1"
                      max="3600"
                      required
                      .value=${String(this.intervalSeconds)}
                      @input=${(e: Event) => {
                        this.intervalSeconds = Number((e.target as HTMLInputElement).value);
                      }}
                    />
                  </label>
                  <div class="form-actions">
                    <button type="submit" class="btn-primary" ?disabled=${this.saving}>
                      ${msg("Save Mod")}
                    </button>
                    <button
                      type="button"
                      @click=${() => {
                        this.promoteTarget = undefined;
                      }}
                    >
                      ${msg("Cancel")}
                    </button>
                  </div>
                </form>
              `
            : ""
        }

        <div class="mod-list">
          ${
            this.mods.length === 0
              ? html`<p class="empty">
                  ${msg("No saved mods yet. Open a canvas card menu (⋯) and click Save as Mod.")}
                </p>`
              : this.mods.map(
                  (v) => html`
                    <div class="mod-row">
                      <div class="mod-info">
                        <div class="mod-title">
                          <strong>${v.mod.title || v.mod.id}</strong>
                          <span
                            class="badge ${v.running ? "on" : v.mod.approved ? "paused" : "pending"}"
                          >
                            ${
                              v.running
                                ? msg("Running")
                                : v.mod.approved
                                  ? msg("Paused")
                                  : msg("Approval needed")
                            }
                          </span>
                        </div>
                        <div class="mod-meta">
                          ${v.mod.operation} · every ${v.mod.interval_seconds}s · ${v.mod.kind}
                        </div>
                        ${
                          v.last_updated
                            ? html`<div class="mod-sub">Updated: ${v.last_updated}</div>`
                            : ""
                        }
                        ${v.last_error ? html`<div class="mod-err">${v.last_error}</div>` : ""}
                      </div>
                      <div class="mod-actions">
                        ${
                          !v.mod.approved
                            ? html`
                                <button
                                  type="button"
                                  class="btn-primary"
                                  ?disabled=${!this.sessionId}
                                  @click=${() =>
                                    void this.runAction(() =>
                                      approveAndEnableMod(this.sessionId, v.mod.id),
                                    )}
                                >
                                  ${msg("Approve & Enable")}
                                </button>
                              `
                            : html`
                                <button
                                  type="button"
                                  class=${v.running ? "" : "btn-primary"}
                                  ?disabled=${!v.running && !this.sessionId}
                                  @click=${() =>
                                    void this.runAction(() =>
                                      setModEnabled(this.sessionId, v.mod.id, !v.running),
                                    )}
                                >
                                  ${v.running ? msg("Pause") : msg("Enable")}
                                </button>
                                <button
                                  type="button"
                                  ?disabled=${!this.sessionId}
                                  @click=${() =>
                                    void this.runAction(() =>
                                      refreshModNow(this.sessionId, v.mod.id),
                                    )}
                                >
                                  ${msg("Refresh")}
                                </button>
                              `
                        }
                        <button
                          type="button"
                          class="btn-danger"
                          @click=${() => void this.runAction(() => deleteMod(v.mod.id))}
                        >
                          ${msg("Delete")}
                        </button>
                      </div>
                    </div>
                  `,
                )
          }
        </div>
      </div>
    `;
  }

  static override styles = [
    controls,
    css`
      :host {
        display: block;
        color: #e8eaed;
      }
      .mods-root {
        padding: 16px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .mods-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .mods-header h2 {
        margin: 0;
        font-size: 15px;
      }
      .close-btn {
        background: transparent;
        border: none;
        color: #9aa0a6;
        font-size: 18px;
        cursor: pointer;
      }
      .err {
        padding: 8px 10px;
        border-radius: 6px;
        background: rgba(239, 68, 68, 0.14);
        color: #fca5a5;
        font-size: 12px;
      }
      .promote-form {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 12px;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.1);
      }
      .promote-form h3 {
        margin: 0 0 4px;
        font-size: 13px;
      }
      .promote-form label {
        display: flex;
        flex-direction: column;
        gap: 4px;
        font-size: 12px;
        color: #9aa0a6;
      }
      .promote-form input,
      .promote-form select {
        background: #0f1116;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 6px;
        color: #e8eaed;
        padding: 6px 8px;
        font-size: 12.5px;
      }
      .form-actions {
        display: flex;
        gap: 8px;
        margin-top: 4px;
      }
      .mod-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .empty {
        margin: 8px 0;
        font-size: 12.5px;
        color: #8b949e;
      }
      .mod-row {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
        padding: 10px;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.08);
      }
      .mod-info {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
      }
      .mod-title {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 13px;
      }
      .badge {
        font-size: 10.5px;
        padding: 2px 6px;
        border-radius: 999px;
      }
      .badge.on {
        background: rgba(52, 211, 153, 0.18);
        color: #34d399;
      }
      .badge.paused {
        background: rgba(156, 163, 175, 0.2);
        color: #d1d5db;
      }
      .badge.pending {
        background: rgba(251, 191, 36, 0.18);
        color: #fbbf24;
      }
      .mod-meta {
        font-size: 12px;
        color: #9aa0a6;
      }
      .mod-sub {
        font-size: 11px;
        color: #6b7280;
      }
      .mod-err {
        font-size: 11.5px;
        color: #fca5a5;
      }
      .mod-actions {
        display: flex;
        gap: 6px;
        flex-shrink: 0;
      }
      .btn-primary {
        background: #2563eb;
        color: #fff;
        border: none;
        border-radius: 6px;
        padding: 5px 10px;
        font-size: 12px;
        cursor: pointer;
      }
      .btn-danger {
        background: #dc2626;
        color: #fff;
        border: none;
        border-radius: 6px;
        padding: 5px 10px;
        font-size: 12px;
        cursor: pointer;
      }
      button {
        background: rgba(255, 255, 255, 0.08);
        color: inherit;
        border: none;
        border-radius: 6px;
        padding: 5px 10px;
        font-size: 12px;
        cursor: pointer;
      }
      button:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
    `,
  ];
}

customElements.define("metamong-mods", MetamongMods);
