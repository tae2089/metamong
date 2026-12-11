import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings, PiModelOption, SettingsView } from "../lib/wails";

const baseView: SettingsView = {
  settings: {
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
  },
  providers: [
    {
      id: "xai",
      name: "xAI (Grok)",
      env_var: "XAI_API_KEY",
      configured: false,
      source: "none",
      masked_hint: "",
    },
  ],
  runtime: {
    pi_available: true,
    pi_path: "/usr/local/bin/pi",
    pi_version: "1.7.0",
    work_dir: "/tmp/work",
  },
};

const samplePiModels: PiModelOption[] = [
  { provider: "xai", id: "grok-4", context: "256K", max_out: "64K", thinking: true, images: true },
  {
    provider: "anthropic",
    id: "claude-sonnet-4",
    context: "200K",
    max_out: "64K",
    thinking: true,
    images: true,
  },
];

const getSettings = vi.fn<() => Promise<SettingsView>>();
const updateSettings = vi.fn<(next: AppSettings) => Promise<SettingsView>>();
const setProviderAPIKey = vi.fn<(provider: string, key: string) => Promise<SettingsView>>();
const deleteProviderAPIKey = vi.fn<(provider: string) => Promise<SettingsView>>();
const listPiModels = vi.fn<() => Promise<PiModelOption[]>>();

vi.mock("../lib/wails", () => ({
  getSettings: () => getSettings(),
  updateSettings: (next: AppSettings) => updateSettings(next),
  setProviderAPIKey: (p: string, k: string) => setProviderAPIKey(p, k),
  deleteProviderAPIKey: (p: string) => deleteProviderAPIKey(p),
  listPiModels: () => listPiModels(),
  registerCanvasAPI: vi.fn(async () => {}),
  checkCanvasAPI: vi.fn(async () => {}),
}));

const { MetamongSettings } = await import("./metamong-settings");

describe("metamong-settings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSettings.mockResolvedValue(structuredClone(baseView));
    listPiModels.mockResolvedValue(structuredClone(samplePiModels));
    updateSettings.mockImplementation(async (next) => ({
      ...structuredClone(baseView),
      settings: next,
    }));
    setProviderAPIKey.mockImplementation(async (provider) => ({
      ...structuredClone(baseView),
      providers: [
        {
          id: provider,
          name: "xAI (Grok)",
          env_var: "XAI_API_KEY",
          configured: true,
          source: "saved",
          masked_hint: "xai-••••1234",
        },
      ],
    }));
    deleteProviderAPIKey.mockResolvedValue(structuredClone(baseView));
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("enforces single-select default checkbox, saves enabled models, and manages API keys", async () => {
    const el = new MetamongSettings();
    document.body.append(el);
    await el.updateComplete;
    await Promise.resolve();
    await el.updateComplete;

    // Models tab
    const tabs = Array.from(el.shadowRoot?.querySelectorAll('[role="tab"]') ?? []);
    (tabs[1] as HTMLButtonElement).click();
    await el.updateComplete;
    expect(el.shadowRoot?.textContent).toContain("1.7.0");

    const grokDefault = el.shadowRoot?.querySelector(
      '[data-model-key="xai/grok-4"] .model-default-cb',
    ) as HTMLInputElement;
    const claudeDefault = el.shadowRoot?.querySelector(
      '[data-model-key="anthropic/claude-sonnet-4"] .model-default-cb',
    ) as HTMLInputElement;

    // Check Grok as default
    grokDefault.checked = true;
    grokDefault.dispatchEvent(new Event("change"));
    await el.updateComplete;
    expect(grokDefault.checked).toBe(true);
    expect(claudeDefault.checked).toBe(false);

    // Check Claude as default -> automatically unchecks Grok
    claudeDefault.checked = true;
    claudeDefault.dispatchEvent(new Event("change"));
    await el.updateComplete;
    expect(grokDefault.checked).toBe(false);
    expect(claudeDefault.checked).toBe(true);

    const saveModelsBtn = el.shadowRoot?.querySelector(
      ".section-head .btn-primary",
    ) as HTMLButtonElement;
    saveModelsBtn.click();
    await Promise.resolve();
    await el.updateComplete;
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        default_provider: "anthropic",
        default_model: "claude-sonnet-4",
        enabled_models: ["xai/grok-4", "anthropic/claude-sonnet-4"],
      }),
    );

    // Accounts & Keys tab
    (tabs[2] as HTMLButtonElement).click();
    await el.updateComplete;
    const keyInput = el.shadowRoot?.querySelector(
      '[data-provider="xai"] input[type="password"]',
    ) as HTMLInputElement;
    keyInput.value = "xai-secret-1234";
    keyInput.dispatchEvent(new Event("input"));
    await el.updateComplete;

    const saveBtn = el.shadowRoot?.querySelector(
      '[data-provider="xai"] .btn-primary',
    ) as HTMLButtonElement;
    saveBtn.click();
    await Promise.resolve();
    await el.updateComplete;
    expect(setProviderAPIKey).toHaveBeenCalledWith("xai", "xai-secret-1234");
    expect(el.shadowRoot?.textContent).toContain("xai-••••1234");

    // Canvas API tab
    (tabs[3] as HTMLButtonElement).click();
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("metamong-api-settings")).not.toBeNull();

    // General tab UI density & font scale controls
    (tabs[0] as HTMLButtonElement).click();
    await el.updateComplete;
    const densitySelect = el.shadowRoot?.querySelector<HTMLSelectElement>("#s-density");
    expect(densitySelect).not.toBeNull();
    if (densitySelect) {
      densitySelect.value = "compact";
      densitySelect.dispatchEvent(new Event("change"));
    }
    await el.updateComplete;
    expect(document.documentElement.dataset.density).toBe("compact");

    const scaleBtns =
      el.shadowRoot?.querySelectorAll<HTMLButtonElement>(".scale-controls button") ?? [];
    expect(scaleBtns.length).toBe(3);
    scaleBtns[1].click(); // +
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("#s-font-scale")?.textContent).toBe("105%");
    scaleBtns[2].click(); // Reset
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector("#s-font-scale")?.textContent).toBe("100%");
  });
});
