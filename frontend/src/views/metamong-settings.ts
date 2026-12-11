import { msg } from "@lit/localize";
import { LitElement, css, html } from "lit";
import { errorText } from "../lib/errors";
import { preferredLocale, setLocale } from "../lib/i18n";
import {
  THEME_CHANGE_EVENT,
  readThemePreference,
  setThemePreference,
  type ThemePreference,
} from "../lib/theme";
import {
  UI_PREFS_CHANGE_EVENT,
  readUIPrefs,
  setUIPrefs,
  type UIDensity,
  type UIPrefs,
} from "../lib/ui-prefs";
import "./metamong-api-settings";
import { controls } from "../lib/styles";
import {
  deleteProviderAPIKey,
  getSettings,
  listPiModels,
  setProviderAPIKey,
  updateSettings,
  type AppSettings,
  type PiModelOption,
  type ProviderStatus,
  type RuntimeInfo,
  type SettingsView,
} from "../lib/wails";

type SettingsTab = "general" | "models" | "accounts" | "canvas-api";

const THINKING_OPTIONS = ["", "off", "minimal", "low", "medium", "high"] as const;

function modelKey(provider: string, id: string): string {
  return `${provider}/${id}`;
}

export class MetamongSettings extends LitElement {
  static override properties = {
    activeTab: { state: true },
    loading: { state: true },
    saving: { state: true },
    error: { state: true },
    statusMsg: { state: true },
    settings: { state: true },
    providers: { state: true },
    runtime: { state: true },
    piModels: { state: true },
    modelsLoading: { state: true },
    modelQuery: { state: true },
    keyDrafts: { state: true },
    busyProvider: { state: true },
    themePref: { state: true },
    uiPrefs: { state: true },
  };

  declare private activeTab: SettingsTab;
  declare private loading: boolean;
  declare private saving: boolean;
  declare private error: string;
  declare private statusMsg: string;
  declare private settings: AppSettings;
  declare private providers: ProviderStatus[];
  declare private runtime: RuntimeInfo;
  declare private piModels: PiModelOption[];
  declare private modelsLoading: boolean;
  declare private modelQuery: string;
  declare private keyDrafts: Record<string, string>;
  declare private busyProvider: string;
  declare private themePref: ThemePreference;
  declare private uiPrefs: UIPrefs;

  constructor() {
    super();
    this.activeTab = "general";
    this.loading = true;
    this.saving = false;
    this.error = "";
    this.statusMsg = "";
    this.settings = {
      locale: "",
      work_dir: "",
      notify_finished: true,
      notify_waiting: true,
      notify_ended: true,
      default_provider: "",
      default_model: "",
      default_thinking: "",
      default_permission_mode: "auto",
      enabled_models: [],
    };
    this.providers = [];
    this.runtime = {
      pi_available: false,
      pi_path: "",
      pi_version: "",
      work_dir: "",
    };
    this.piModels = [];
    this.modelsLoading = false;
    this.modelQuery = "";
    this.keyDrafts = {};
    this.busyProvider = "";
    this.themePref = readThemePreference();
    this.uiPrefs = readUIPrefs();
  }

  private onThemeChanged = (e: Event): void => {
    const detail = (e as CustomEvent<ThemePreference>).detail;
    if (detail === "system" || detail === "dark" || detail === "light") {
      this.themePref = detail;
    }
  };

  private onUIPrefsChanged = (e: Event): void => {
    const detail = (e as CustomEvent<UIPrefs>).detail;
    if (detail) this.uiPrefs = detail;
  };

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(THEME_CHANGE_EVENT, this.onThemeChanged);
    window.addEventListener(UI_PREFS_CHANGE_EVENT, this.onUIPrefsChanged);
    void this.load();
  }

  override disconnectedCallback(): void {
    window.removeEventListener(THEME_CHANGE_EVENT, this.onThemeChanged);
    window.removeEventListener(UI_PREFS_CHANGE_EVENT, this.onUIPrefsChanged);
    super.disconnectedCallback();
  }

  private async load(): Promise<void> {
    this.loading = true;
    this.error = "";
    try {
      const view = await getSettings();
      this.applyView(view);
      void this.loadPiModels();
    } catch (err) {
      this.error = errorText(err);
    } finally {
      this.loading = false;
    }
  }

  private async loadPiModels(): Promise<void> {
    this.modelsLoading = true;
    try {
      this.piModels = await listPiModels();
    } catch {
      this.piModels = [];
    } finally {
      this.modelsLoading = false;
    }
  }

  private applyView(view: SettingsView): void {
    this.settings = {
      ...view.settings,
      enabled_models: [...(view.settings.enabled_models ?? [])],
    };
    this.providers = [...(view.providers ?? [])];
    this.runtime = { ...view.runtime };
    this.dispatchEvent(
      new CustomEvent<SettingsView>("settings-updated", {
        detail: view,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private async saveSettings(patch: Partial<AppSettings>): Promise<void> {
    const next: AppSettings = { ...this.settings, ...patch };
    this.saving = true;
    this.error = "";
    this.statusMsg = "";
    try {
      const view = await updateSettings(next);
      this.applyView(view);
      if (patch.locale !== undefined) {
        const target =
          patch.locale === "ko" || patch.locale === "en"
            ? patch.locale
            : preferredLocale(navigator.languages);
        await setLocale(target);
      }
      this.statusMsg = msg("Saved");
    } catch (err) {
      this.error = errorText(err);
    } finally {
      this.saving = false;
    }
  }

  private toggleModelEnabled(m: PiModelOption, checked: boolean): void {
    const key = modelKey(m.provider, m.id);
    const current = this.settings.enabled_models ?? [];
    const next = checked
      ? current.includes(key)
        ? current
        : [...current, key]
      : current.filter((x) => x !== key);
    this.settings = { ...this.settings, enabled_models: next };
  }

  /**
   * Single-select default checkbox: checking a new model automatically unchecks
   * the previous default and ensures the chosen model is enabled for chat.
   */
  private toggleModelDefault(m: PiModelOption, checked: boolean): void {
    if (!checked) {
      this.settings = { ...this.settings, default_provider: "", default_model: "" };
      return;
    }
    const key = modelKey(m.provider, m.id);
    const current = this.settings.enabled_models ?? [];
    const enabled = current.includes(key) ? current : [...current, key];
    this.settings = {
      ...this.settings,
      default_provider: m.provider,
      default_model: m.id,
      enabled_models: enabled,
    };
  }

  private async handleSaveKey(providerId: string): Promise<void> {
    const key = (this.keyDrafts[providerId] ?? "").trim();
    if (!key) return;
    this.busyProvider = providerId;
    this.error = "";
    this.statusMsg = "";
    try {
      const view = await setProviderAPIKey(providerId, key);
      this.applyView(view);
      this.keyDrafts = { ...this.keyDrafts, [providerId]: "" };
      this.statusMsg = msg("API key saved");
      void this.loadPiModels();
    } catch (err) {
      this.error = errorText(err);
    } finally {
      this.busyProvider = "";
    }
  }

  private async handleDeleteKey(providerId: string): Promise<void> {
    this.busyProvider = providerId;
    this.error = "";
    this.statusMsg = "";
    try {
      const view = await deleteProviderAPIKey(providerId);
      this.applyView(view);
      this.statusMsg = msg("API key removed");
      void this.loadPiModels();
    } catch (err) {
      this.error = errorText(err);
    } finally {
      this.busyProvider = "";
    }
  }

  private handleClose(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private renderGeneral() {
    return html`
      <section class="section">
        <h3>${msg("General")}</h3>
        <div class="field-row">
          <div class="field-info">
            <label for="s-locale">${msg("Language")}</label>
            <span class="hint">${msg("Choose the display language for Metamong.")}</span>
          </div>
          <select
            id="s-locale"
            .value=${this.settings.locale}
            ?disabled=${this.saving}
            @change=${(e: Event) => {
              const val = (e.target as HTMLSelectElement).value;
              void this.saveSettings({ locale: val });
            }}
          >
            <option value="">${msg("System default")}</option>
            <option value="ko">한국어</option>
            <option value="en">English</option>
          </select>
        </div>

        <div class="field-row">
          <div class="field-info">
            <label for="s-theme">${msg("Appearance")}</label>
            <span class="hint">${msg("Switch between dark, light, or system theme.")}</span>
          </div>
          <select
            id="s-theme"
            .value=${this.themePref}
            @change=${(e: Event) => {
              const val = (e.target as HTMLSelectElement).value as ThemePreference;
              this.themePref = val;
              setThemePreference(val);
            }}
          >
            <option value="system">${msg("System default")}</option>
            <option value="dark">${msg("Dark")}</option>
            <option value="light">${msg("Light")}</option>
          </select>
        </div>
        <div class="field-row">
          <div class="field-meta">
            <label for="s-density">${msg("UI density")}</label>
            <span class="hint"
              >${msg("Compact fits more cards on screen; Comfortable adds breathing room.")}</span
            >
          </div>
          <select
            id="s-density"
            .value=${this.uiPrefs.density}
            @change=${(e: Event) => {
              const density = (e.target as HTMLSelectElement).value as UIDensity;
              this.uiPrefs = setUIPrefs({ density });
            }}
          >
            <option value="comfortable">${msg("Comfortable")}</option>
            <option value="compact">${msg("Compact")}</option>
          </select>
        </div>
        <div class="field-row">
          <div class="field-meta">
            <label for="s-font-scale">${msg("Font size")}</label>
            <span class="hint"
              >${msg("Adjust overall interface scale (Cmd+ / Cmd- / Cmd+0).")}</span
            >
          </div>
          <div class="scale-controls">
            <button
              type="button"
              class="btn"
              @click=${() => {
                this.uiPrefs = setUIPrefs({ fontScale: this.uiPrefs.fontScale - 0.05 });
              }}
            >
              −
            </button>
            <span id="s-font-scale">${Math.round(this.uiPrefs.fontScale * 100)}%</span>
            <button
              type="button"
              class="btn"
              @click=${() => {
                this.uiPrefs = setUIPrefs({ fontScale: this.uiPrefs.fontScale + 0.05 });
              }}
            >
              +
            </button>
            <button
              type="button"
              class="btn"
              @click=${() => {
                this.uiPrefs = setUIPrefs({ fontScale: 1 });
              }}
            >
              ${msg("Reset")}
            </button>
          </div>
        </div>

        <div class="field-col">
          <label for="s-workdir">${msg("Workspace folder")}</label>
          <span class="hint">
            ${msg("Directory passed to new Pi sessions. Leave blank for the default folder.")}
          </span>
          <div class="inline-form">
            <input
              id="s-workdir"
              type="text"
              .value=${this.settings.work_dir}
              placeholder=${this.runtime.work_dir || msg("Default workspace")}
              @input=${(e: Event) => {
                this.settings = {
                  ...this.settings,
                  work_dir: (e.target as HTMLInputElement).value,
                };
              }}
            />
            <button
              type="button"
              class="btn-primary"
              ?disabled=${this.saving}
              @click=${() => void this.saveSettings({ work_dir: this.settings.work_dir })}
            >
              ${msg("Save")}
            </button>
          </div>
        </div>
      </section>

      <section class="section">
        <h3>${msg("Desktop notifications")}</h3>
        <div class="toggle-group">
          <label class="toggle-row">
            <span>${msg("Notify when agent finishes responding")}</span>
            <input
              type="checkbox"
              .checked=${this.settings.notify_finished}
              @change=${(e: Event) =>
                void this.saveSettings({
                  notify_finished: (e.target as HTMLInputElement).checked,
                })}
            />
          </label>
          <label class="toggle-row">
            <span>${msg("Notify when agent is waiting for form input")}</span>
            <input
              type="checkbox"
              .checked=${this.settings.notify_waiting}
              @change=${(e: Event) =>
                void this.saveSettings({
                  notify_waiting: (e.target as HTMLInputElement).checked,
                })}
            />
          </label>
          <label class="toggle-row">
            <span>${msg("Notify when a session ends")}</span>
            <input
              type="checkbox"
              .checked=${this.settings.notify_ended}
              @change=${(e: Event) =>
                void this.saveSettings({
                  notify_ended: (e.target as HTMLInputElement).checked,
                })}
            />
          </label>
        </div>
      </section>
    `;
  }

  private renderModels() {
    const query = this.modelQuery.trim().toLowerCase();
    const enabledSet = new Set(this.settings.enabled_models ?? []);
    const defaultKey =
      this.settings.default_provider && this.settings.default_model
        ? modelKey(this.settings.default_provider, this.settings.default_model)
        : "";

    const filtered = this.piModels.filter((m) => {
      if (!query) return true;
      return `${m.provider}/${m.id}`.toLowerCase().includes(query);
    });

    return html`
      <section class="section">
        <div class="section-head">
          <div>
            <h3>${msg("Available models from Pi")}</h3>
            <p class="hint">
              ${msg(
                "Check the models you want visible in chat, and check one as Default for new sessions.",
              )}
            </p>
          </div>
          <button
            type="button"
            class="btn-primary"
            ?disabled=${this.saving}
            @click=${() =>
              void this.saveSettings({
                enabled_models: this.settings.enabled_models,
                default_provider: this.settings.default_provider,
                default_model: this.settings.default_model,
              })}
          >
            ${msg("Save")}
          </button>
        </div>

        <div class="model-toolbar">
          <input
            class="model-search"
            type="text"
            placeholder=${msg("Filter models (e.g. grok, claude, gpt)…")}
            .value=${this.modelQuery}
            @input=${(e: Event) => {
              this.modelQuery = (e.target as HTMLInputElement).value;
            }}
          />
          <span class="count-pill">
            ${
              enabledSet.size > 0
                ? `${enabledSet.size} ${msg("selected")}`
                : msg("All models shown")
            }
          </span>
        </div>

        <div class="model-list">
          ${
            this.modelsLoading
              ? html`<div class="empty-box">${msg("Loading models from Pi…")}</div>`
              : filtered.length === 0
                ? html`<div class="empty-box">${msg("No matching Pi models found.")}</div>`
                : filtered.map((m) => {
                    const key = modelKey(m.provider, m.id);
                    const isEnabled = enabledSet.has(key);
                    const isDefault = defaultKey === key;
                    return html`
                      <div class="model-row ${isDefault ? "is-default" : ""}" data-model-key=${key}>
                        <label class="model-check">
                          <input
                            type="checkbox"
                            class="model-enable-cb"
                            .checked=${isEnabled}
                            @change=${(e: Event) =>
                              this.toggleModelEnabled(m, (e.target as HTMLInputElement).checked)}
                          />
                          <span class="model-info">
                            <span class="model-id">${m.id}</span>
                            <span class="model-meta">
                              <span class="provider-tag">${m.provider}</span>
                              ${m.context ? html`<span>${m.context}</span>` : ""}
                              ${m.thinking ? html`<span>thinking</span>` : ""}
                            </span>
                          </span>
                        </label>
                        <label class="default-check">
                          <input
                            type="checkbox"
                            class="model-default-cb"
                            .checked=${isDefault}
                            @change=${(e: Event) =>
                              this.toggleModelDefault(m, (e.target as HTMLInputElement).checked)}
                          />
                          <span>${msg("Default")}</span>
                        </label>
                      </div>
                    `;
                  })
          }
        </div>
      </section>

      <section class="section">
        <h3>${msg("Thinking & permissions")}</h3>
        <div class="field-col">
          <span class="label-text">${msg("Default thinking level")}</span>
          <div class="chip-row">
            ${THINKING_OPTIONS.map(
              (lvl) => html`
                <button
                  type="button"
                  class="chip ${this.settings.default_thinking === lvl ? "active" : ""}"
                  @click=${() => void this.saveSettings({ default_thinking: lvl })}
                >
                  ${lvl || msg("Default")}
                </button>
              `,
            )}
          </div>
        </div>

        <div class="field-col">
          <span class="label-text">${msg("Default permission mode")}</span>
          <div class="chip-row">
            ${(["auto", "ask"] as const).map(
              (mode) => html`
                <button
                  type="button"
                  class="chip ${this.settings.default_permission_mode === mode ? "active" : ""}"
                  @click=${() => void this.saveSettings({ default_permission_mode: mode })}
                >
                  ${mode === "auto" ? msg("Auto") : msg("Ask before tools")}
                </button>
              `,
            )}
          </div>
        </div>
      </section>

      <section class="section">
        <h3>${msg("Pi runtime")}</h3>
        <div class="runtime-card">
          <span class="rt-dot ${this.runtime.pi_available ? "ok" : "bad"}"></span>
          <div class="rt-body">
            <div class="rt-title">
              ${
                this.runtime.pi_available
                  ? `${msg("Pi CLI detected")} ${this.runtime.pi_version ? `(${this.runtime.pi_version})` : ""}`
                  : msg("Pi CLI not found in PATH")
              }
            </div>
            <div class="hint">
              ${
                this.runtime.pi_available
                  ? this.runtime.pi_path
                  : "npm install -g @earendil-works/pi-coding-agent"
              }
            </div>
          </div>
        </div>
      </section>
    `;
  }

  private renderAccounts() {
    return html`
      <section class="section">
        <h3>${msg("Providers & API keys")}</h3>
        <p class="hint">
          ${msg("Keys are stored locally with 0600 permissions and injected into new Pi sessions.")}
        </p>
        <div class="provider-list">
          ${this.providers.map((p) => {
            const busy = this.busyProvider === p.id;
            const draft = this.keyDrafts[p.id] ?? "";
            return html`
              <div class="provider-card" data-provider=${p.id}>
                <div class="provider-head">
                  <div>
                    <div class="provider-name">${p.name}</div>
                    <div class="hint">${p.env_var}</div>
                  </div>
                  <span class="badge ${p.configured ? "badge-ok" : "badge-none"}">
                    ${
                      p.source === "saved"
                        ? `${msg("Saved")} · ${p.masked_hint}`
                        : p.source === "env"
                          ? msg("Environment")
                          : msg("Not set")
                    }
                  </span>
                </div>
                <div class="inline-form">
                  <input
                    type="password"
                    autocomplete="off"
                    placeholder=${p.configured ? msg("Replace API key…") : msg("Paste API key…")}
                    .value=${draft}
                    ?disabled=${busy}
                    @input=${(e: Event) => {
                      this.keyDrafts = {
                        ...this.keyDrafts,
                        [p.id]: (e.target as HTMLInputElement).value,
                      };
                    }}
                  />
                  <button
                    type="button"
                    class="btn-primary"
                    ?disabled=${busy || !draft.trim()}
                    @click=${() => void this.handleSaveKey(p.id)}
                  >
                    ${msg("Save")}
                  </button>
                  ${
                    p.source === "saved"
                      ? html`
                          <button
                            type="button"
                            class="btn-danger"
                            ?disabled=${busy}
                            @click=${() => void this.handleDeleteKey(p.id)}
                          >
                            ${msg("Remove")}
                          </button>
                        `
                      : ""
                  }
                </div>
              </div>
            `;
          })}
        </div>
      </section>
    `;
  }

  override render() {
    const tabs: Array<{ id: SettingsTab; label: string }> = [
      { id: "general", label: msg("General") },
      { id: "models", label: msg("Models") },
      { id: "accounts", label: msg("Accounts & Keys") },
      { id: "canvas-api", label: msg("Canvas API") },
    ];

    return html`
      <div class="settings-shell" role="dialog" aria-label=${msg("Settings")}>
        <aside class="nav" role="tablist" aria-orientation="vertical">
          <div class="nav-title">${msg("Settings")}</div>
          ${tabs.map(
            (t) => html`
              <button
                type="button"
                role="tab"
                class="nav-item ${this.activeTab === t.id ? "active" : ""}"
                aria-selected=${this.activeTab === t.id ? "true" : "false"}
                @click=${() => {
                  this.activeTab = t.id;
                  this.error = "";
                  this.statusMsg = "";
                }}
              >
                ${t.label}
              </button>
            `,
          )}
          <div class="nav-footer">⌘ ,</div>
        </aside>

        <div class="content">
          <header class="content-head">
            <div class="feedback">
              ${this.error ? html`<span class="err-msg" role="alert">${this.error}</span>` : ""}
              ${
                !this.error && this.statusMsg
                  ? html`<span class="ok-msg" role="status">${this.statusMsg}</span>`
                  : ""
              }
            </div>
            <button
              type="button"
              class="close-btn"
              aria-label=${msg("Close settings")}
              @click=${this.handleClose}
            >
              ×
            </button>
          </header>

          <div class="content-body">
            ${
              this.loading
                ? html`<div class="hint">${msg("Loading settings…")}</div>`
                : this.activeTab === "general"
                  ? this.renderGeneral()
                  : this.activeTab === "models"
                    ? this.renderModels()
                    : this.activeTab === "accounts"
                      ? this.renderAccounts()
                      : html`<metamong-api-settings
                          @close=${this.handleClose}
                        ></metamong-api-settings>`
            }
          </div>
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
      .settings-shell {
        display: grid;
        grid-template-columns: 196px minmax(0, 1fr);
        height: min(680px, 84vh);
        min-height: 480px;
      }
      .nav {
        background: rgba(12, 14, 18, 0.92);
        border-right: 1px solid rgba(255, 255, 255, 0.08);
        padding: 20px 14px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .nav-title {
        font-size: 14px;
        font-weight: 700;
        padding: 4px 12px 14px;
        color: #e8eaed;
      }
      .nav-item {
        text-align: left;
        padding: 10px 12px;
        border-radius: 8px;
        font-size: 13px;
        color: #9aa0a6;
        border: 1px solid transparent;
      }
      .nav-item:hover {
        background: rgba(255, 255, 255, 0.06);
        color: #e8eaed;
      }
      .nav-item.active {
        background: rgba(37, 99, 235, 0.22);
        border-color: rgba(59, 130, 246, 0.3);
        color: #fff;
        font-weight: 600;
      }
      .nav-footer {
        margin-top: auto;
        padding: 10px 12px 0;
        font-size: 11.5px;
        color: #6b7280;
      }
      .content {
        display: flex;
        flex-direction: column;
        min-height: 0;
        min-width: 0;
      }
      .content-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 24px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        min-height: 50px;
        box-sizing: border-box;
      }
      .feedback {
        font-size: 12.5px;
      }
      .err-msg {
        color: #f87171;
      }
      .ok-msg {
        color: #34d399;
      }
      .close-btn {
        font-size: 18px;
        line-height: 1;
        padding: 4px 10px;
      }
      .content-body {
        flex: 1;
        overflow-y: auto;
        padding: 24px 28px 32px;
        display: flex;
        flex-direction: column;
        gap: 28px;
      }
      .section {
        display: flex;
        flex-direction: column;
        gap: 16px;
      }
      .section + .section {
        padding-top: 24px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
      }
      .section-head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 16px;
      }
      h3 {
        margin: 0 0 4px;
        font-size: 14.5px;
        font-weight: 600;
      }
      .field-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 20px;
        padding: 4px 0;
      }
      .field-info,
      .field-col {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .label-text,
      label {
        font-size: 13px;
        font-weight: 500;
      }
      .hint {
        font-size: 12px;
        line-height: 1.45;
        color: #9aa0a6;
        margin: 0;
      }
      select,
      input[type="text"],
      input[type="password"] {
        background: #121317;
        color: #e8eaed;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 7px;
        padding: 8px 12px;
        font: inherit;
        font-size: 13px;
      }
      .inline-form {
        display: flex;
        gap: 10px;
        align-items: center;
        margin-top: 4px;
      }
      .inline-form input {
        flex: 1;
        min-width: 0;
      }
      .toggle-group {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .toggle-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        padding: 10px 14px;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.03);
        border: 1px solid rgba(255, 255, 255, 0.06);
        cursor: pointer;
        font-weight: 400;
      }
      .toggle-row:hover {
        background: rgba(255, 255, 255, 0.05);
      }
      .model-toolbar {
        display: flex;
        align-items: center;
        gap: 12px;
      }
      .model-search {
        flex: 1;
        min-width: 0;
      }
      .count-pill {
        font-size: 11.5px;
        color: #9aa0a6;
        white-space: nowrap;
        padding: 4px 10px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.05);
      }
      .model-list {
        max-height: 280px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 4px 2px;
      }
      .empty-box {
        padding: 24px 16px;
        text-align: center;
        color: #9aa0a6;
        font-size: 12.5px;
        border: 1px dashed rgba(255, 255, 255, 0.12);
        border-radius: 8px;
      }
      .model-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 14px;
        padding: 10px 14px;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.03);
        border: 1px solid rgba(255, 255, 255, 0.07);
      }
      .model-row:hover {
        background: rgba(255, 255, 255, 0.055);
      }
      .model-row.is-default {
        background: rgba(37, 99, 235, 0.14);
        border-color: rgba(59, 130, 246, 0.4);
      }
      .model-check {
        display: flex;
        align-items: center;
        gap: 12px;
        flex: 1;
        min-width: 0;
        cursor: pointer;
      }
      .model-info {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
      }
      .model-id {
        font-size: 13px;
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .model-meta {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 11.5px;
        color: #9aa0a6;
      }
      .provider-tag {
        padding: 1px 6px;
        border-radius: 4px;
        background: rgba(255, 255, 255, 0.08);
        color: #d1d5db;
      }
      .default-check {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        color: #9aa0a6;
        cursor: pointer;
        flex-shrink: 0;
        padding: 4px 8px;
        border-radius: 6px;
      }
      .model-row.is-default .default-check {
        color: #93c5fd;
        font-weight: 600;
      }
      .chip-row {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: 2px;
      }
      .chip {
        font-size: 12px;
        padding: 6px 12px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.1);
        color: #d1d5db;
      }
      .chip.active {
        background: rgba(37, 99, 235, 0.28);
        border-color: rgba(59, 130, 246, 0.55);
        color: #fff;
      }
      .btn-primary {
        background: #2563eb;
        color: #fff;
        border: none;
        padding: 8px 14px;
        font-size: 12.5px;
        font-weight: 600;
        border-radius: 7px;
        flex-shrink: 0;
      }
      .btn-primary:hover:not(:disabled) {
        background: #1d4ed8;
      }
      .btn-primary:disabled {
        opacity: 0.45;
        cursor: default;
      }
      .btn-danger {
        background: rgba(239, 68, 68, 0.16);
        color: #fca5a5;
        border: 1px solid rgba(239, 68, 68, 0.35);
        padding: 8px 12px;
        font-size: 12.5px;
        border-radius: 7px;
        flex-shrink: 0;
      }
      .runtime-card {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 14px 16px;
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.08);
      }
      .rt-dot {
        width: 9px;
        height: 9px;
        border-radius: 50%;
        flex-shrink: 0;
      }
      .rt-dot.ok {
        background: #34d399;
      }
      .rt-dot.bad {
        background: #f87171;
      }
      .rt-title {
        font-size: 13px;
        font-weight: 600;
        margin-bottom: 2px;
      }
      .provider-list {
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .provider-card {
        padding: 16px 18px;
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.03);
        border: 1px solid rgba(255, 255, 255, 0.08);
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .provider-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .provider-name {
        font-size: 13.5px;
        font-weight: 600;
        margin-bottom: 2px;
      }
      .badge {
        font-size: 11.5px;
        padding: 3px 10px;
        border-radius: 999px;
      }
      .badge-ok {
        background: rgba(52, 211, 153, 0.16);
        color: #6ee7b7;
        border: 1px solid rgba(52, 211, 153, 0.3);
      }
      .badge-none {
        background: rgba(255, 255, 255, 0.06);
        color: #9aa0a6;
      }
      .scale-controls {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
      }
    `,
  ];
}

customElements.define("metamong-settings", MetamongSettings);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-settings": MetamongSettings;
  }
}
