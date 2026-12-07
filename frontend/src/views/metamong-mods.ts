import { msg } from "@lit/localize";
import { LitElement, css, html, type PropertyValues } from "lit";
import { errorText } from "../lib/errors";
import { CUSTOM_MOD_TEMPLATES } from "../lib/mod-templates";
import { controls } from "../lib/styles";
import {
  approveAndEnableMod,
  deleteMod,
  listModOperations,
  listMods,
  onModChanged,
  promoteCardToMod,
  refreshModNow,
  saveCustomMod,
  setModEnabled,
  type DiffLine,
  type ModStatusView,
} from "../lib/wails";

export interface PromoteModTarget {
  sessionId: string;
  surfaceId: string;
  title: string;
}

const DEFAULT_CUSTOM_CODE = `<div id="root">Waiting for data...</div>
<script>
  window.metamong.onData(function(data) {
    document.getElementById("root").textContent = JSON.stringify(data, null, 2);
  });
</script>`;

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
    editingCustom: { state: true },
    modId: { state: true },
    modTitle: { state: true },
    customCode: { state: true },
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
  declare private editingCustom: boolean;
  declare private modId: string;
  declare private modTitle: string;
  declare private customCode: string;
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
    this.editingCustom = false;
    this.modId = "";
    this.modTitle = "";
    this.customCode = DEFAULT_CUSTOM_CODE;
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
      this.editingCustom = false;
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

  private openNewCustomEditor(): void {
    this.promoteTarget = undefined;
    this.editingCustom = true;
    this.modId = "";
    this.modTitle = "";
    this.customCode = DEFAULT_CUSTOM_CODE;
    this.operation = "";
    this.argsJson = "{}";
    this.intervalSeconds = 10;
    this.error = "";
  }

  private openEditCustomEditor(v: ModStatusView): void {
    this.promoteTarget = undefined;
    this.editingCustom = true;
    this.modId = v.mod.id;
    this.modTitle = v.mod.title;
    this.customCode = v.mod.code ?? "";
    this.operation = v.mod.operation ?? "";
    this.argsJson = JSON.stringify(v.mod.arguments ?? {});
    this.intervalSeconds = v.mod.interval_seconds || 10;
    this.error = "";
  }

  private parseArgs(): Record<string, unknown> | null {
    const rawArgs = this.argsJson.trim();
    if (!rawArgs) return {};
    try {
      const parsed: unknown = JSON.parse(rawArgs);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        this.error = msg("Arguments must be a JSON object.");
        return null;
      }
      return parsed as Record<string, unknown>;
    } catch {
      this.error = msg("Arguments must be valid JSON.");
      return null;
    }
  }

  private async handlePromote(e: Event): Promise<void> {
    e.preventDefault();
    if (!this.promoteTarget || this.saving) return;
    this.error = "";
    const parsedArgs = this.parseArgs();
    if (!parsedArgs) return;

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

  private async handleSaveCustom(e: Event): Promise<void> {
    e.preventDefault();
    if (this.saving) return;
    this.error = "";
    const parsedArgs = this.parseArgs();
    if (!parsedArgs) return;

    this.saving = true;
    try {
      await saveCustomMod(
        this.modId.trim(),
        this.modTitle.trim(),
        this.customCode,
        this.operation.trim(),
        parsedArgs,
        Number(this.intervalSeconds) || 10,
      );
      this.editingCustom = false;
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

  private renderDiff(lines: DiffLine[]) {
    return html`
      <div class="diff-box" aria-label=${msg("Code diff for approval")}>
        ${lines.map(
          (l) => html`
            <div class="diff-line diff-${l.kind}">
              <span class="diff-sign"
                >${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}</span
              >
              <span>${l.text}</span>
            </div>
          `,
        )}
      </div>
    `;
  }

  private renderCustomEditor() {
    return html`
      <form class="promote-form" @submit=${this.handleSaveCustom}>
        <h3>${msg("Sandboxed Custom Mod (HTML/CSS/JS)")}</h3>
        <div class="template-strip">
          <span class="template-label">${msg("Starter templates")}</span>
          ${CUSTOM_MOD_TEMPLATES.map(
            (tpl) => html`
              <button
                type="button"
                class="template-btn"
                data-template=${tpl.id}
                @click=${() => {
                  this.modId = tpl.id;
                  this.modTitle = tpl.title;
                  this.customCode = tpl.code;
                  this.intervalSeconds = tpl.intervalSeconds;
                }}
              >
                ${tpl.label}
              </button>
            `,
          )}
        </div>
        <label>
          <span>${msg("Mod ID")}</span>
          <input
            type="text"
            required
            placeholder="e.g. live_kanban"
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
          <span>${msg("Sandboxed HTML / CSS / JS")}</span>
          <textarea
            rows="8"
            required
            .value=${this.customCode}
            @input=${(e: Event) => {
              this.customCode = (e.target as HTMLTextAreaElement).value;
            }}
          ></textarea>
        </label>
        <label>
          <span>${msg("Canvas API operation (optional)")}</span>
          <input
            type="text"
            placeholder="Leave empty for a pure local widget"
            .value=${this.operation}
            @input=${(e: Event) => {
              this.operation = (e.target as HTMLInputElement).value;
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
            ${msg("Save for Approval")}
          </button>
          <button
            type="button"
            @click=${() => {
              this.editingCustom = false;
            }}
          >
            ${msg("Cancel")}
          </button>
        </div>
      </form>
    `;
  }

  override render() {
    return html`
      <div class="mods-root">
        <header class="mods-header">
          <h2>${msg("Mods")}</h2>
          <div class="header-actions">
            <button type="button" class="btn-primary" @click=${this.openNewCustomEditor}>
              + ${msg("Custom Mod")}
            </button>
            <button
              type="button"
              class="close-btn"
              @click=${() => this.dispatchEvent(new CustomEvent("close"))}
            >
              ×
            </button>
          </div>
        </header>

        ${this.error ? html`<div class="err" role="alert">${this.error}</div>` : ""}
        ${this.editingCustom ? this.renderCustomEditor() : ""}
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
                  ${msg("No saved mods yet. Promote a canvas card (⋯ → Save as Mod) or create a sandboxed Custom Mod.")}
                </p>`
              : this.mods.map(
                  (v) => html`
                    <div class="mod-card">
                      <div class="mod-row">
                        <div class="mod-info">
                          <div class="mod-title">
                            <strong>${v.mod.title || v.mod.id}</strong>
                            <span class="badge type-badge">
                              ${v.mod.type === "custom" ? msg("Custom") : msg("Declarative")}
                            </span>
                            <span
                              class="badge ${
                                v.running ? "on" : v.needs_approval ? "pending" : "paused"
                              }"
                            >
                              ${
                                v.running
                                  ? msg("Running")
                                  : v.needs_approval
                                    ? msg("Approval needed")
                                    : msg("Paused")
                              }
                            </span>
                          </div>
                          <div class="mod-meta">
                            ${v.mod.operation || msg("Local widget")} · every
                            ${v.mod.interval_seconds}s · ${v.mod.kind}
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
                            v.mod.type === "custom"
                              ? html`
                                  <button
                                    type="button"
                                    @click=${() => this.openEditCustomEditor(v)}
                                  >
                                    ${msg("Edit")}
                                  </button>
                                `
                              : ""
                          }
                          ${
                            v.needs_approval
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
                      ${
                        v.needs_approval && v.pending_diff && v.pending_diff.length > 0
                          ? this.renderDiff(v.pending_diff)
                          : ""
                      }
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
      .header-actions {
        display: flex;
        align-items: center;
        gap: 8px;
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
      .promote-form select,
      .promote-form textarea {
        background: #0f1116;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 6px;
        color: #e8eaed;
        padding: 6px 8px;
        font-size: 12.5px;
        font-family: inherit;
      }
      .promote-form textarea {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12px;
      }
      .form-actions {
        display: flex;
        gap: 8px;
        margin-top: 4px;
      }
      .template-strip {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
      }
      .template-label {
        font-size: 11px;
        color: #9aa0a6;
      }
      .template-btn {
        padding: 3px 8px;
        border-radius: 999px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: transparent;
        color: #e8eaed;
        font-size: 11px;
        cursor: pointer;
      }
      .template-btn:hover {
        background: rgba(255, 255, 255, 0.08);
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
      .mod-card {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 10px;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.08);
      }
      .mod-row {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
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
        gap: 6px;
        font-size: 13px;
        flex-wrap: wrap;
      }
      .badge {
        font-size: 10.5px;
        padding: 2px 6px;
        border-radius: 999px;
      }
      .type-badge {
        background: rgba(96, 165, 250, 0.16);
        color: #93c5fd;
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
      .diff-box {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11.5px;
        background: #0b0d12;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 6px;
        padding: 6px;
        max-height: 180px;
        overflow: auto;
      }
      .diff-line {
        display: flex;
        gap: 6px;
        white-space: pre-wrap;
        word-break: break-all;
      }
      .diff-add {
        background: rgba(34, 197, 94, 0.16);
        color: #86efac;
      }
      .diff-del {
        background: rgba(239, 68, 68, 0.16);
        color: #fca5a5;
      }
      .diff-ctx {
        color: #9aa0a6;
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
