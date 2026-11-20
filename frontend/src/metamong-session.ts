import { LitElement, css, html, type PropertyValues, type SVGTemplateResult } from "lit";
import "./metamong-canvas";
import type { WaitingForm } from "./metamong-canvas";
import "./metamong-chat";
import "./metamong-display-menu";
import "./metamong-terminal";
import type { CanvasAgentRequest } from "./metamong-surface-card";
import { reopenIcon, terminalIcon } from "./icons";
import { controls } from "./styles";
import {
  changeModel,
  changePermissionMode,
  confirmConversationClear,
  listMCPServers,
  sendMessage,
  setChatPermissions,
  type SessionInfo,
  type MCPServerStatus,
} from "./wails";
import type { ReopenRequest } from "./metamong-chat";
import { errorText } from "./errors";
import { msg, str } from "@lit/localize";

type View = "terminal" | "chat";

function models() {
  return [
    { id: "opus", name: "Claude Opus", use: msg("Complex analysis and long tasks") },
    { id: "sonnet", name: "Claude Sonnet", use: msg("Everyday tasks and balanced answers") },
    { id: "haiku", name: "Claude Haiku", use: msg("Short, fast answers") },
  ] as const;
}

function efforts() {
  return [
    { id: "", label: msg("Default") },
    { id: "low", label: msg("Low") },
    { id: "medium", label: msg("Medium") },
    { id: "high", label: msg("High") },
    { id: "xhigh", label: msg("Very high") },
    { id: "max", label: msg("Max") },
  ] as const;
}

function permissionModeLabel(mode: string): string | undefined {
  switch (mode) {
    case "default":
      return msg("Default checks");
    case "manual":
      return msg("Manual checks");
    case "plan":
      return msg("Plan");
    case "acceptEdits":
      return msg("Accept edits");
    case "auto":
      return msg("Auto");
    case "dontAsk":
      return msg("Deny without asking");
    case "bypassPermissions":
      return msg("Skip permission checks");
    default:
      return undefined;
  }
}

const selectablePermissionModes = ["manual", "plan", "acceptEdits"];

// Continuing a reply cut off by quitting (spec §4.6): the message sent once
// the reopened Claude is ready, how often readiness is checked, and how long
// to wait.
const continueText = "Continue from where you left off.";
const continueCheckMs = 200;
const continueReadyTimeoutMs = 30000;

function mcpStateLabel(state: string): string {
  switch (state) {
    case "connected":
      return msg("Connected");
    case "failed":
      return msg("Connection failed");
    case "auth":
      return msg("Needs sign-in");
    case "pending":
      return msg("Waiting for approval");
    case "disabled":
      return msg("Disabled");
    default:
      return msg("Unknown");
  }
}

/**
 * One session tab's content: the canvas as the main area and the agent panel
 * (conversation or terminal) on the right. The panel can be closed; its views
 * stay mounted so they keep receiving output. New and reopened sessions start
 * in the terminal view (docs/frontend.md).
 */
export class MetamongSession extends LitElement {
  static override properties = {
    info: { attribute: false },
    active: { type: Boolean },
    panelOpen: { type: Boolean },
    panelWidth: { type: Number },
    view: { state: true },
    waitingForms: { state: true },
    chatFocus: { state: true },
    modelPickerOpen: { state: true },
    modelQuery: { state: true },
    draftEffort: { state: true },
    draftFastMode: { state: true },
    mcpOpen: { state: true },
    mcpLoading: { state: true },
    mcpError: { state: true },
    mcpServers: { state: true },
  };

  declare info: SessionInfo;
  /** True while this session's tab is the active tab. */
  declare active: boolean;
  /** False while the user has collapsed the agent panel. */
  declare panelOpen: boolean;
  /** The agent panel width in px; 0 uses the default width. */
  declare panelWidth: number;
  declare view: View;
  declare waitingForms: WaitingForm[];
  declare chatFocus: boolean;
  declare modelPickerOpen: boolean;
  declare modelQuery: string;
  declare draftEffort: string;
  declare draftFastMode: boolean;
  declare mcpOpen: boolean;
  declare mcpLoading: boolean;
  declare mcpError: boolean;
  declare mcpServers: MCPServerStatus[];
  private canvasReceipt?: { id: string; finish: (error?: Error) => void };
  private switchingView = false;
  private changingModel = false;
  /** The chat asked to reopen and continue a cut-off reply, so the reopened
   * session stays in the chat view. */
  private continuing = false;
  private continueTimer: ReturnType<typeof setTimeout> | undefined;
  private viewError = "";
  private readonly canvasAutoSend =
    (import.meta.env.DEV && import.meta.env.MODE === "development") ||
    new URLSearchParams(location.search).get("canvas-live-send") === "1";

  static override styles = [
    controls,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        height: 100%;
      }
      :host([hidden]) {
        display: none;
      }
      [hidden] {
        display: none !important;
      }
      /* Canvas and panel are inset rounded panes, like an IDE tool window. */
      .body {
        flex: 1;
        display: flex;
        min-height: 0;
        padding: 0 8px 8px;
      }
      metamong-canvas,
      aside {
        border: 1px solid var(--mm-border);
        border-radius: 12px;
        background: var(--mm-pane);
      }
      metamong-canvas {
        flex: 1;
        min-width: 0;
        min-height: 0;
      }
      aside {
        /* The canvas keeps at least 320px whatever width is asked for. */
        width: min(var(--mm-panel-width), calc(100% - 320px));
        flex: none;
        display: flex;
        flex-direction: column;
        min-height: 0;
        overflow: hidden;
      }
      .panel-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        height: 36px;
        padding: 0 8px;
        border-bottom: 1px solid var(--mm-border);
      }
      [role="group"] {
        display: flex;
        align-self: stretch;
      }
      [role="group"] button {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        border-radius: 0;
        padding: 0 12px;
        color: var(--mm-muted);
        border-bottom: 2px solid transparent;
      }
      [role="group"] button:hover {
        background: transparent;
        color: var(--mm-text);
      }
      [role="group"] [aria-pressed="true"] {
        color: var(--mm-text);
        border-bottom-color: var(--mm-accent);
      }
      .spacer {
        flex: 1;
      }
      .mcp-panel {
        padding: 8px 12px;
        max-height: min(220px, 30vh);
        overflow: auto;
        border: 1px solid var(--mm-border);
        border-radius: 10px;
        background: var(--mm-pane);
      }
      .mcp-panel header,
      .mcp-panel li {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
      }
      .mcp-panel ul {
        padding: 0;
        margin: 8px 0;
      }
      .mcp-panel li {
        padding: 4px 0;
      }
      .mcp-actions {
        display: flex;
        gap: 4px;
      }
      .model-picker {
        position: relative;
      }
      .model-options {
        position: absolute;
        z-index: 2;
        right: 0;
        bottom: calc(100% + 4px);
        display: grid;
        gap: 4px;
        width: min(300px, 42vw);
        max-height: 45vh;
        overflow: auto;
        padding: 8px;
        border: 1px solid var(--mm-border);
        border-radius: 8px;
        background: var(--mm-pane);
      }
      .model-options p {
        margin: 0;
        font-size: 12px;
      }
      .model-options input {
        min-width: 0;
        padding: 7px;
        color: inherit;
        background: var(--mm-surface);
        border: 1px solid var(--mm-border);
        border-radius: 6px;
      }
      .model-options button {
        text-align: start;
      }
      .model-options small {
        display: block;
        color: var(--mm-muted);
      }
      .effort-options {
        margin: 4px 0 0;
        padding: 6px 0 0;
        border: 0;
        border-top: 1px solid var(--mm-border);
        min-width: 0;
      }
      .effort-options button[aria-pressed="true"] {
        background: var(--mm-accent-soft);
      }
      /* The gap between the panes is the drag handle; a line shows on hover. */
      .edge {
        flex: none;
        width: 8px;
        cursor: col-resize;
        display: grid;
        place-items: center;
      }
      .edge::after {
        content: "";
        width: 2px;
        height: 32px;
        border-radius: 1px;
        background: var(--mm-border-strong);
        transition: background 0.15s;
      }
      .edge:hover::after,
      .edge:focus-visible::after,
      .edge.dragging::after {
        height: 100%;
        background: var(--mm-accent);
      }
      .edge:focus-visible {
        outline: none;
      }
      .views {
        flex: 1;
        min-height: 0;
      }
      .body.chat-focus aside {
        width: 100%;
        box-sizing: border-box;
      }
      .body.chat-focus metamong-canvas,
      .body.chat-focus .edge {
        display: none;
      }
      .body.chat-focus .views {
        width: min(100%, 860px);
        margin-inline: auto;
      }
    `,
  ];

  constructor() {
    super();
    this.active = false;
    this.panelOpen = true;
    this.panelWidth = 0;
    this.view = "terminal";
    this.waitingForms = [];
    this.chatFocus = false;
    this.modelPickerOpen = false;
    this.modelQuery = "";
    this.draftEffort = "";
    this.draftFastMode = false;
    this.mcpOpen = false;
    this.mcpLoading = false;
    this.mcpError = false;
    this.mcpServers = [];
  }

  /** A reopened session starts in the terminal view (docs/frontend.md). */
  override willUpdate(changed: PropertyValues<this>) {
    const before = changed.get("info");
    if (changed.has("info") && !before && this.info.chat_permissions) this.view = "chat";
    if (before?.status === "exited" && this.info.status !== "exited") {
      if (!this.changingModel && !this.continuing) this.view = "terminal";
      this.continuing = false;
    }
    const receipt = this.canvasReceipt;
    if (receipt && this.info.received_prompt_id === receipt.id) receipt.finish();
    else if (receipt && this.info.status === "exited")
      receipt.finish(
        new Error(msg("Claude exited, so the app could not confirm the request was received.")),
      );
  }

  override disconnectedCallback() {
    clearTimeout(this.continueTimer);
    this.canvasReceipt?.finish(
      new Error(
        msg("The session view closed, so the app could not confirm the request was received."),
      ),
    );
    super.disconnectedCallback();
  }

  private onCanvasAgentRequest = (event: CustomEvent<CanvasAgentRequest>) => {
    if (!this.canvasAutoSend) return;
    event.detail.result = this.sendCanvasRequest(event.detail.text);
  };

  private async sendCanvasRequest(text: string) {
    if (
      !this.active ||
      this.canvasReceipt ||
      (this.info.status !== "idle" && this.info.status !== "done")
    ) {
      throw new Error(msg("The agent cannot take the next request yet."));
    }
    const terminal = this.renderRoot.querySelector("metamong-terminal");
    if (!terminal?.claimClaudePrompt()) {
      throw new Error(msg("Could not find Claude's main prompt."));
    }
    const id = crypto.randomUUID();
    const received = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          this.canvasReceipt?.finish(
            new Error(
              msg("Could not confirm Claude received the request. Check the conversation."),
            ),
          ),
        10000,
      );
      this.canvasReceipt = {
        id,
        finish: (error) => {
          clearTimeout(timer);
          this.canvasReceipt = undefined;
          if (error) reject(error);
          else resolve();
        },
      };
    });
    try {
      await Promise.all([sendMessage(this.info.session_id, text, id), received]);
    } catch (error) {
      this.failCanvasReceipt(id);
      throw error;
    }
  }

  private failCanvasReceipt(id: string) {
    const receipt = this.canvasReceipt;
    if (receipt?.id === id)
      receipt.finish(new Error(msg("Could not send the request to the agent.")));
  }

  /** Opens the search of the view the user sees: the terminal or the chat (spec §4.6). */
  openSearch() {
    if (this.view === "terminal") this.renderRoot.querySelector("metamong-terminal")?.openSearch();
    else this.renderRoot.querySelector("metamong-chat")?.openSearch();
  }

  private async selectView(view: View) {
    if (this.view === view || this.switchingView) return;
    const { session_id, status } = this.info;
    this.switchingView = true;
    this.viewError = "";
    try {
      if (status !== "exited") await setChatPermissions(session_id, view === "chat");
      this.view = view;
    } catch {
      this.viewError = msg("Could not switch the session's permission view. Try again.");
    } finally {
      this.switchingView = false;
      this.requestUpdate();
    }
  }

  private openModelPicker() {
    this.mcpOpen = false;
    this.modelPickerOpen = true;
    this.modelQuery = "";
    this.draftEffort = this.info.requested_effort ?? "";
    this.draftFastMode = this.info.fast_mode_requested ?? false;
    void this.updateComplete.then(() =>
      this.renderRoot.querySelector<HTMLInputElement>(".model-options input")?.focus(),
    );
  }

  private async openMCPPanel() {
    const opening = !this.mcpOpen;
    this.modelPickerOpen = false;
    this.mcpOpen = true;
    if (opening) {
      void this.updateComplete.then(() => {
        this.renderRoot.querySelector<HTMLButtonElement>(".mcp-close")?.focus();
      });
    }
    if (this.mcpLoading) return;
    this.mcpLoading = true;
    this.mcpError = false;
    try {
      this.mcpServers = await listMCPServers(this.info.session_id);
    } catch {
      this.mcpError = true;
      this.mcpServers = [];
    } finally {
      this.mcpLoading = false;
    }
  }

  private closeMCPPanel() {
    this.mcpOpen = false;
    this.renderRoot.querySelector("metamong-chat")?.focusComposer();
  }

  /** Reopens a session cut off by quitting, staying in the chat view (spec §4.6). */
  private continueInterrupted = (event: CustomEvent<ReopenRequest>) => {
    this.continuing = true;
    const detail: ReopenRequest = {
      settled: (ok) => {
        if (ok) this.continueWhenReady();
        else this.continuing = false;
        event.detail.settled(ok);
      },
    };
    this.dispatchEvent(new CustomEvent("reopen", { detail }));
  };

  /**
   * Sends continueText once the reopened Claude shows its main prompt
   * (spec §4.6). Status idle alone is not enough: it is set before Claude
   * starts. Nothing is sent if Claude exits again first.
   */
  private continueWhenReady() {
    clearTimeout(this.continueTimer);
    const deadline = Date.now() + continueReadyTimeoutMs;
    let started = false;
    const check = () => {
      this.continueTimer = undefined;
      if (this.info.status !== "exited") started = true;
      else if (started) return;
      if (
        this.canChangeModel &&
        this.renderRoot.querySelector("metamong-terminal")?.claimClaudePrompt()
      ) {
        sendMessage(this.info.session_id, continueText).catch((error: unknown) => {
          this.viewError = errorText(error);
          this.requestUpdate();
        });
        return;
      }
      if (Date.now() >= deadline) {
        this.viewError = msg(
          "Claude did not get ready, so the reply was not continued. Send a message to continue.",
        );
        this.requestUpdate();
        return;
      }
      this.continueTimer = setTimeout(check, continueCheckMs);
    };
    check();
  }

  /** Runs a Claude command in the same session without showing the terminal (spec §4.6). */
  private async runClaudeCommand(command: "/compact" | "/clear" | "/context") {
    if (!this.active || !this.canChangeModel) return;
    this.viewError = "";
    try {
      if (!this.renderRoot.querySelector("metamong-terminal")?.claimClaudePrompt()) {
        throw new Error(msg("Could not find Claude's main prompt."));
      }
      await sendMessage(this.info.session_id, command);
    } catch (error) {
      this.viewError = errorText(error);
    } finally {
      this.requestUpdate();
    }
  }

  private async clearConversation() {
    if (!this.canChangeModel) return;
    try {
      if (!(await confirmConversationClear())) return;
    } catch (error) {
      this.viewError = errorText(error);
      this.requestUpdate();
      return;
    }
    await this.runClaudeCommand("/clear");
  }

  private requestedPermissionMode = "";

  private async openPermissionPicker() {
    this.openModelPicker();
    await this.updateComplete;
    this.renderRoot
      .querySelector<HTMLSelectElement>(`select[aria-label="${msg("Change permission mode")}"]`)
      ?.focus();
  }

  private async selectPermissionMode(event: Event) {
    const select = event.currentTarget as HTMLSelectElement;
    const mode = select.value;
    if (!selectablePermissionModes.includes(mode) || this.changingModel || !this.canChangeModel)
      return;
    this.changingModel = true;
    this.viewError = "";
    this.requestUpdate();
    try {
      await changePermissionMode(this.info.session_id, mode);
      this.requestedPermissionMode = mode;
    } catch (error) {
      this.viewError = errorText(error);
    } finally {
      select.value = "";
      this.changingModel = false;
      this.requestUpdate();
    }
  }

  private async selectModel(model: string) {
    if (this.changingModel || !this.canChangeModel) return;
    this.changingModel = true;
    this.viewError = "";
    this.requestUpdate();
    try {
      const fastMode = model === "opus" && this.draftFastMode;
      await changeModel(this.info.session_id, model, this.draftEffort, fastMode);
      this.modelPickerOpen = false;
    } catch (error) {
      this.viewError = errorText(error);
    } finally {
      this.changingModel = false;
      this.requestUpdate();
    }
  }

  private get canChangeModel() {
    return (
      (this.info.status === "idle" || this.info.status === "done") && !this.waitingForms.length
    );
  }

  override render() {
    const id = this.info.session_id;
    const observedModel = this.info.model_version?.match(
      /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2})(?=-|\[|$))?(?:-[a-z0-9-]+)?(\[1m\])?$/u,
    );
    const modelSelection =
      this.info.usage?.model && observedModel ? observedModel[1] : this.info.requested_model;
    const modelTitle =
      observedModel && (!modelSelection || modelSelection === observedModel[1])
        ? `Claude ${observedModel[1][0].toUpperCase()}${observedModel[1].slice(1)} ${observedModel[2]}${observedModel[3] ? "." + observedModel[3] : ""}${observedModel[4] ? msg(" · 1M context") : ""}`
        : (models().find(({ id }) => id === modelSelection)?.name ?? msg("Change model"));
    const currentModel = models().find(({ id }) => id === (modelSelection || observedModel?.[1]));
    const filteredModels = models().filter(({ name, use }) =>
      `${name} ${use}`.toLowerCase().includes(this.modelQuery.trim().toLowerCase()),
    );
    const focused =
      this.panelOpen && this.view === "chat" && this.chatFocus && !this.waitingForms.length;
    return html`
      <div class=${focused ? "body chat-focus" : "body"}>
        <metamong-canvas
          .sessionId=${id}
          .sessionStatus=${this.info.status}
          @canvas-agent-request=${this.onCanvasAgentRequest}
          @waiting-forms=${(event: CustomEvent<WaitingForm[]>) => (this.waitingForms = event.detail)}
        ></metamong-canvas>
        <div
          class="edge"
          role="separator"
          aria-orientation="vertical"
          aria-label=${msg("Panel size")}
          tabindex="0"
          ?hidden=${!this.panelOpen}
          @keydown=${this.onEdgeKeydown}
          @pointerdown=${this.onEdgePointerdown}
        ></div>
        <aside
          aria-label=${msg("Agent panel")}
          ?hidden=${!this.panelOpen}
          style=${this.panelWidth > 0 ? `--mm-panel-width: ${this.panelWidth}px` : ""}
        >
          <div class="panel-head">
            <div role="group" aria-label=${msg("View")}>
              ${this.renderViewButton("chat", msg("Chat"))}
              ${this.renderViewButton("terminal", msg("Terminal"), terminalIcon(14))}
            </div>
            <span class="spacer"></span>
            ${
              this.view === "chat"
                ? html`<metamong-display-menu></metamong-display-menu>
                    <button
                      type="button"
                      aria-pressed=${focused ? "true" : "false"}
                      ?disabled=${this.waitingForms.length > 0}
                      @click=${() => (this.chatFocus = !this.chatFocus)}
                    >
                      ${focused ? msg("Show canvas too") : msg("Wide view")}
                    </button>`
                : null
            }
            ${
              this.info.status === "exited"
                ? html`<button
                    type="button"
                    class="icon"
                    aria-label=${msg("Reopen session")}
                    title=${msg("Reopen")}
                    @click=${() => this.dispatchEvent(new CustomEvent("reopen"))}
                  >
                    ${reopenIcon(16)}
                  </button>`
                : null
            }
          </div>
          ${this.viewError ? html`<p role="alert">${this.viewError}</p>` : null}
          <div class="views">
            <metamong-terminal
              .sessionId=${id}
              .active=${this.active && this.panelOpen && this.view === "terminal"}
              ?hidden=${this.view !== "terminal"}
            ></metamong-terminal>
            <metamong-chat
              .sessionId=${id}
              .usage=${this.info.usage}
              .receivedPromptId=${this.info.received_prompt_id ?? ""}
              .completedPromptId=${this.info.completed_prompt_id ?? ""}
              .completedPromptFailed=${this.info.completed_prompt_failed ?? false}
              .subagentPolling=${this.active && this.panelOpen && this.view === "chat"}
              .status=${this.info.status}
              .interrupted=${this.info.interrupted ?? false}
              .waitingForms=${this.waitingForms}
              ?can-fork=${this.info.can_fork}
              ?hidden=${this.view !== "chat"}
              @show-form=${(event: CustomEvent<string>) =>
                this.renderRoot.querySelector("metamong-canvas")?.revealWaitingForm(event.detail)}
              @show-terminal=${() => this.selectView("terminal")}
              @continue-interrupted=${this.continueInterrupted}
              @open-model=${this.openModelPicker}
              @open-mcp=${this.openMCPPanel}
              @plan=${this.openPermissionPicker}
              @compact=${() => this.runClaudeCommand("/compact")}
              @clear=${this.clearConversation}
              @open-context=${() => this.runClaudeCommand("/context")}
              @open-fast=${this.openModelPicker}
              @toggle-canvas=${() => {
                if (!this.waitingForms.length) this.chatFocus = !this.chatFocus;
              }}
              @new-session=${() => this.dispatchEvent(new CustomEvent("new-session"))}
              @fork-session=${(event: CustomEvent<string | undefined>) =>
                this.dispatchEvent(new CustomEvent("fork-session", { detail: event.detail }))}
              @resume-session=${() => this.dispatchEvent(new CustomEvent("resume-session"))}
            >
              ${
                this.mcpOpen
                  ? html`<section
                      slot="composer-panel"
                      class="mcp-panel"
                      aria-label=${msg("MCP servers")}
                      @keydown=${(event: KeyboardEvent) => {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          this.closeMCPPanel();
                        }
                      }}
                    >
                      <header>
                        <strong>${msg("MCP servers")}</strong>
                        <div class="mcp-actions">
                          <button
                            type="button"
                            ?disabled=${this.mcpLoading}
                            @click=${this.openMCPPanel}
                          >
                            ${msg("Refresh")}
                          </button>
                          <button class="mcp-close" type="button" @click=${this.closeMCPPanel}>
                            ${msg("Close")}
                          </button>
                        </div>
                      </header>
                      <p>${msg("Connection check results for the work folder.")}</p>
                      ${this.mcpLoading ? html`<p role="status">${msg("Checking server status")}</p>` : null}
                      ${this.mcpError ? html`<p role="alert">${msg("Could not load Claude's MCP list.")}</p>` : null}
                      <ul>
                        <li><span>metamong</span><span>${msg("Provided by the app")}</span></li>
                        ${this.mcpServers
                          .filter(({ name }) => name !== "metamong")
                          .map(
                            (server) =>
                              html`<li>
                                <span>${server.name}</span
                                ><span>${mcpStateLabel(server.state)}</span>
                              </li>`,
                          )}
                      </ul>
                    </section>`
                  : null
              }
              <div
                slot="composer-model"
                class="model-picker"
                @keydown=${(e: KeyboardEvent) => {
                  if (e.key === "Escape") {
                    this.modelPickerOpen = false;
                    this.renderRoot
                      .querySelector<HTMLButtonElement>(".model-picker > button")
                      ?.focus();
                  }
                }}
              >
                <button
                  type="button"
                  aria-label=${msg("Change this session's model")}
                  aria-expanded=${this.modelPickerOpen ? "true" : "false"}
                  @click=${() => {
                    if (this.modelPickerOpen) this.modelPickerOpen = false;
                    else this.openModelPicker();
                  }}
                >
                  ${this.changingModel ? msg("Changing model…") : modelTitle}
                  ${efforts().find(({ id }) => id === this.info.requested_effort)?.label ?? ""}
                </button>
                ${
                  this.modelPickerOpen
                    ? html`<div
                        class="model-options"
                        role="group"
                        aria-label=${msg("Claude model")}
                      >
                        <p>
                          ${msg("Permission mode ·")}
                          ${permissionModeLabel(this.info.permission_mode ?? "") ?? msg("Not confirmed")}
                        </p>
                        ${
                          this.requestedPermissionMode &&
                          this.requestedPermissionMode !== this.info.permission_mode
                            ? html`<small role="status"
                                >${msg(
                                  str`${permissionModeLabel(this.requestedPermissionMode) ?? ""} requested · Claude has not confirmed`,
                                )}</small
                              >`
                            : null
                        }
                        <label>
                          ${msg("Change permission mode")}
                          <select
                            aria-label=${msg("Change permission mode")}
                            ?disabled=${this.changingModel || !this.canChangeModel}
                            @change=${this.selectPermissionMode}
                          >
                            <option value="">${msg("Choose a mode")}</option>
                            ${selectablePermissionModes.map((mode) => html`<option value=${mode}>${permissionModeLabel(mode)}</option>`)}
                          </select>
                        </label>
                        <input
                          type="search"
                          aria-label=${msg("Search models")}
                          placeholder=${msg("Search models")}
                          .value=${this.modelQuery}
                          @input=${(event: Event) => (this.modelQuery = (event.target as HTMLInputElement).value)}
                          @keydown=${(event: KeyboardEvent) => {
                            if (event.key !== "Enter" || event.isComposing) return;
                            event.preventDefault();
                            if (filteredModels.length === 1)
                              void this.selectModel(filteredModels[0].id);
                          }}
                        />
                        ${!this.canChangeModel ? html`<p>${msg("You can change the model after Claude finishes responding.")}</p>` : null}
                        ${!filteredModels.length ? html`<p role="status">${msg("No results.")}</p>` : null}
                        ${filteredModels.map(
                          (model) =>
                            html`<button
                              type="button"
                              aria-pressed=${currentModel?.id === model.id ? "true" : "false"}
                              ?disabled=${!this.canChangeModel || this.changingModel}
                              @click=${() => this.selectModel(model.id)}
                            >
                              ${observedModel?.[1] === model.id && (!modelSelection || modelSelection === model.id) ? modelTitle : model.name}
                              ${(modelSelection || observedModel?.[1]) === model.id ? "✓" : ""}
                              <small>${model.use}</small>
                            </button>`,
                        )}
                        <fieldset class="effort-options" ?disabled=${this.changingModel}>
                          <legend>${msg("Effort")}</legend>
                          ${efforts().map(
                            ({ id, label }) =>
                              html`<button
                                type="button"
                                aria-pressed=${this.draftEffort === id ? "true" : "false"}
                                @click=${() => (this.draftEffort = id)}
                              >
                                ${label}
                              </button>`,
                          )}
                        </fieldset>
                        <fieldset class="effort-options" ?disabled=${this.changingModel}>
                          <legend>${msg("Speed")}</legend>
                          <label
                            ><input
                              type="checkbox"
                              .checked=${this.draftFastMode}
                              @change=${(event: Event) => (this.draftFastMode = (event.target as HTMLInputElement).checked)}
                            />${msg("Fast mode")}</label
                          >
                          <p>
                            ${msg(
                              "Applies only to Opus. Your account must allow it, and it may cost extra.",
                            )}
                          </p>
                          ${this.info.fast_mode_requested ? html`<p role="status">${msg("Fast mode requested · not confirmed yet")}</p>` : null}
                        </fieldset>
                        ${
                          currentModel &&
                          (this.draftEffort !== (this.info.requested_effort ?? "") ||
                            (currentModel.id === "opus" &&
                              this.draftFastMode !== (this.info.fast_mode_requested ?? false)))
                            ? html`<button
                                type="button"
                                ?disabled=${!this.canChangeModel || this.changingModel}
                                @click=${() => this.selectModel(currentModel.id)}
                              >
                                ${msg("Apply settings")}
                              </button>`
                            : null
                        }
                      </div>`
                    : null
                }
              </div>
            </metamong-chat>
          </div>
        </aside>
      </div>
    `;
  }

  /** Asks the owner to set the panel width; the app clamps and stores it. */
  private resize(width: number) {
    this.dispatchEvent(new CustomEvent("panel-resize", { detail: Math.round(width) }));
  }

  /** The width the panel has on screen, or the requested one before layout. */
  private currentWidth(): number {
    const shown = this.shadowRoot?.querySelector("aside")?.getBoundingClientRect().width ?? 0;
    return shown > 0 ? shown : this.panelWidth;
  }

  private onEdgeKeydown(e: KeyboardEvent) {
    const step = e.key === "ArrowLeft" ? 16 : e.key === "ArrowRight" ? -16 : 0;
    if (step === 0) return;
    e.preventDefault();
    this.resize(this.currentWidth() + step);
  }

  private onEdgePointerdown(e: PointerEvent) {
    if (e.button !== 0) return;
    const edge = e.currentTarget as HTMLElement;
    const body = this.shadowRoot?.querySelector<HTMLElement>(".body");
    if (!body) return;
    e.preventDefault();
    edge.setPointerCapture(e.pointerId);
    edge.classList.add("dragging");
    const move = (m: PointerEvent) => {
      const box = body.getBoundingClientRect();
      // The canvas keeps at least 320px.
      this.resize(Math.min(box.right - m.clientX, box.width - 320));
    };
    const end = () => {
      edge.classList.remove("dragging");
      edge.removeEventListener("pointermove", move);
      edge.removeEventListener("pointerup", end);
      edge.removeEventListener("pointercancel", end);
    };
    edge.addEventListener("pointermove", move);
    edge.addEventListener("pointerup", end);
    edge.addEventListener("pointercancel", end);
  }

  private renderViewButton(view: View, label: string, icon?: SVGTemplateResult) {
    return html`<button
      type="button"
      aria-pressed=${this.view === view ? "true" : "false"}
      @click=${() => this.selectView(view)}
    >
      ${icon}${label}
    </button>`;
  }
}

customElements.define("metamong-session", MetamongSession);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-session": MetamongSession;
  }
}
