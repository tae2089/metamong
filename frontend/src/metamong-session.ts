import { LitElement, css, html, type PropertyValues } from "lit";
import "./metamong-canvas";
import type { WaitingForm } from "./metamong-canvas";
import "./metamong-chat";
import "./metamong-terminal";
import type { CanvasAgentRequest } from "./metamong-surface-card";
import { reopenIcon } from "./icons";
import { controls } from "./styles";
import {
  changeModel,
  changePermissionMode,
  confirmConversationClear,
  listMCPServers,
  sendMessage,
  setChatPermissions,
  writeTerminal,
  type SessionInfo,
  type MCPServerStatus,
} from "./wails";

type View = "terminal" | "chat";

const models = [
  { id: "opus", name: "Claude Opus", use: "복잡한 분석과 긴 작업" },
  { id: "sonnet", name: "Claude Sonnet", use: "일상 작업과 균형 잡힌 응답" },
  { id: "haiku", name: "Claude Haiku", use: "짧고 빠른 응답" },
] as const;

const efforts = [
  { id: "", label: "기본" },
  { id: "low", label: "낮음" },
  { id: "medium", label: "중간" },
  { id: "high", label: "높음" },
  { id: "xhigh", label: "매우 높음" },
  { id: "max", label: "최대" },
] as const;

const permissionModeLabels: Record<string, string> = {
  default: "기본 확인",
  manual: "수동 확인",
  plan: "계획",
  acceptEdits: "편집 허용",
  auto: "자동",
  dontAsk: "확인 없이 거절",
  bypassPermissions: "권한 검사 건너뛰기",
};

const selectablePermissionModes = ["manual", "plan", "acceptEdits"];

const mcpStateLabel: Record<string, string> = {
  connected: "연결됨",
  failed: "연결 실패",
  auth: "인증 필요",
  pending: "승인 대기",
  disabled: "비활성",
};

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
    setupOpen: { state: true },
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
  declare setupOpen: boolean;
  private setupCommand = "";
  private setupCommandPrepared = false;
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
      .views.setup-open {
        display: grid;
        grid-template-rows: minmax(0, 1fr) minmax(0, 1fr);
      }
      .views.setup-open metamong-terminal {
        min-height: 0;
        border-bottom: 1px solid var(--mm-border);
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
    this.setupOpen = false;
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
    if (before?.status === "exited" && this.info.status !== "exited" && !this.changingModel) {
      this.setupOpen = false;
      this.view = "terminal";
    }
    const receipt = this.canvasReceipt;
    if (receipt && this.info.received_prompt_id === receipt.id) receipt.finish();
    else if (receipt && this.info.status === "exited")
      receipt.finish(new Error("Claude가 종료되어 요청의 수신 여부를 확인하지 못했습니다."));
  }

  override disconnectedCallback() {
    this.canvasReceipt?.finish(
      new Error("세션 화면이 닫혀 요청의 수신 여부를 확인하지 못했습니다."),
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
      throw new Error("Agent가 다음 요청을 받을 수 있는 상태가 아닙니다.");
    }
    const terminal = this.renderRoot.querySelector("metamong-terminal");
    if (!terminal?.claimClaudePrompt()) {
      throw new Error("Claude 일반 입력창을 확인할 수 없습니다.");
    }
    const id = crypto.randomUUID();
    const received = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          this.canvasReceipt?.finish(
            new Error("Claude의 요청 수신 여부를 확인하지 못했습니다. 대화 기록을 확인해 주세요."),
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
    if (receipt?.id === id) receipt.finish(new Error("Agent 요청 전송에 실패했습니다."));
  }

  private async selectView(view: View) {
    if (this.view === view || this.switchingView) return;
    const { session_id, status } = this.info;
    this.switchingView = true;
    this.viewError = "";
    try {
      if (status !== "exited") await setChatPermissions(session_id, view === "chat");
      this.setupOpen = false;
      this.view = view;
    } catch {
      this.viewError = "세션의 권한 보기를 바꾸지 못했습니다. 다시 시도하세요.";
    } finally {
      this.switchingView = false;
      this.requestUpdate();
    }
  }

  private async toggleSetup() {
    if (this.switchingView || this.info.status === "exited") return;
    this.switchingView = true;
    this.viewError = "";
    try {
      await setChatPermissions(this.info.session_id, this.setupOpen);
      this.setupOpen = !this.setupOpen;
      if (!this.setupOpen) this.setupCommand = "";
    } catch {
      this.viewError = "초기 설정 화면을 전환하지 못했습니다. 다시 시도하세요.";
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

  private async openSetupCommand(
    command:
      "/model" | "/mcp" | "/rewind" | "/context" | "/usage" | "/compact" | "/clear" | "/fast",
  ) {
    if (this.info.status === "exited") return;
    this.setupCommand = command;
    this.setupCommandPrepared = false;
    if (!this.setupOpen) await this.toggleSetup();
    await this.updateComplete;
    // Opening the terminal can resize Claude and redraw its input box.
    await new Promise<void>((resolve) => setTimeout(resolve, 160));
    const terminal = this.renderRoot.querySelector("metamong-terminal");
    if (!this.setupOpen || this.setupCommand !== command || !terminal?.claimClaudePrompt()) return;
    try {
      await writeTerminal(this.info.session_id, `\x1b[200~${command}\x1b[201~`);
      if (this.setupOpen && this.setupCommand === command) this.setupCommandPrepared = true;
    } catch {
      // The setup panel still gives the user the exact command to enter.
    }
    this.requestUpdate();
  }

  private async prepareConversationClear() {
    if (!this.canChangeModel) return;
    try {
      if ((await confirmConversationClear()) && this.active && this.canChangeModel) {
        await this.openSetupCommand("/clear");
      }
    } catch (error) {
      this.viewError = error instanceof Error ? error.message : String(error);
      this.requestUpdate();
    }
  }

  private async openPermissionModes() {
    if (this.info.status === "exited" || this.switchingView) return;
    this.modelPickerOpen = false;
    this.setupCommand = "";
    if (!this.setupOpen) await this.toggleSetup();
    if (this.setupOpen) this.setupCommand = "permissions";
    this.requestUpdate();
  }

  private requestedPermissionMode = "";

  private async openPermissionPicker() {
    this.openModelPicker();
    await this.updateComplete;
    this.renderRoot
      .querySelector<HTMLSelectElement>('select[aria-label="권한 모드 변경"]')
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
      this.viewError = error instanceof Error ? error.message : String(error);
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
      this.viewError = error instanceof Error ? error.message : String(error);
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
        ? `Claude ${observedModel[1][0].toUpperCase()}${observedModel[1].slice(1)} ${observedModel[2]}${observedModel[3] ? "." + observedModel[3] : ""}${observedModel[4] ? " · 1M 컨텍스트" : ""}`
        : (models.find(({ id }) => id === modelSelection)?.name ?? "모델 변경");
    const currentModel = models.find(({ id }) => id === (modelSelection || observedModel?.[1]));
    const filteredModels = models.filter(({ name, use }) =>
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
          aria-label="패널 크기"
          tabindex="0"
          ?hidden=${!this.panelOpen}
          @keydown=${this.onEdgeKeydown}
          @pointerdown=${this.onEdgePointerdown}
        ></div>
        <aside
          aria-label="에이전트 패널"
          ?hidden=${!this.panelOpen}
          style=${this.panelWidth > 0 ? `--mm-panel-width: ${this.panelWidth}px` : ""}
        >
          <div class="panel-head">
            <div role="group" aria-label="보기">
              ${this.renderViewButton("chat", "대화")}
              ${this.renderViewButton("terminal", "터미널")}
            </div>
            <span class="spacer"></span>
            ${
              this.view === "chat"
                ? html`<button
                    type="button"
                    aria-pressed=${focused ? "true" : "false"}
                    ?disabled=${this.waitingForms.length > 0}
                    @click=${() => (this.chatFocus = !this.chatFocus)}
                  >
                    ${focused ? "캔버스 함께 보기" : "넓게 보기"}
                  </button>`
                : null
            }
            ${
              this.view === "chat" && this.info.status !== "exited"
                ? html`<button
                    type="button"
                    aria-expanded=${this.setupOpen ? "true" : "false"}
                    @click=${this.toggleSetup}
                  >
                    ${this.setupOpen ? "초기 설정 닫기" : "로그인·초기 설정"}
                  </button>`
                : null
            }
            ${
              this.info.status === "exited"
                ? html`<button
                    type="button"
                    class="icon"
                    aria-label="세션 다시 열기"
                    title="다시 열기"
                    @click=${() => this.dispatchEvent(new CustomEvent("reopen"))}
                  >
                    ${reopenIcon(16)}
                  </button>`
                : null
            }
          </div>
          ${this.viewError ? html`<p role="alert">${this.viewError}</p>` : null}
          ${
            this.setupOpen && this.setupCommand
              ? html`<p role="status">
                  ${
                    this.setupCommand === "permissions"
                      ? html`Claude의 일반 입력창에서 <kbd>Shift</kbd> + <kbd>Tab</kbd>으로 권한
                          모드를 고르세요. 선택한 모드는 Claude가 다음 이벤트에 기록하면 채팅에도
                          표시됩니다.`
                      : this.setupCommandPrepared
                        ? html`Claude 입력창에 <code>${this.setupCommand}</code>를 넣었습니다.
                            Enter로 실행하세요.`
                        : html`Claude 입력창에서 <code>${this.setupCommand}</code>를 실행하세요.`
                  }
                </p>`
              : null
          }
          <div class=${this.setupOpen ? "views setup-open" : "views"}>
            <metamong-terminal
              .sessionId=${id}
              .active=${this.active && this.panelOpen && (this.view === "terminal" || this.setupOpen)}
              ?hidden=${this.view !== "terminal" && !this.setupOpen}
            ></metamong-terminal>
            <metamong-chat
              .sessionId=${id}
              .usage=${this.info.usage}
              .receivedPromptId=${this.info.received_prompt_id ?? ""}
              .completedPromptId=${this.info.completed_prompt_id ?? ""}
              .completedPromptFailed=${this.info.completed_prompt_failed ?? false}
              .subagentPolling=${this.active && this.panelOpen && this.view === "chat" && !this.setupOpen}
              .status=${this.info.status}
              .waitingForms=${this.waitingForms}
              ?can-fork=${this.info.can_fork}
              ?hidden=${this.view !== "chat"}
              ?inert=${this.setupOpen}
              @show-form=${(event: CustomEvent<string>) =>
                this.renderRoot.querySelector("metamong-canvas")?.revealWaitingForm(event.detail)}
              @show-terminal=${() => this.selectView("terminal")}
              @open-model=${this.openModelPicker}
              @open-mcp=${this.openMCPPanel}
              @open-permission-modes=${this.openPermissionModes}
              @plan=${this.openPermissionPicker}
              @open-rewind=${() => this.openSetupCommand("/rewind")}
              @compact=${() => this.openSetupCommand("/compact")}
              @clear=${this.prepareConversationClear}
              @open-context=${() => this.openSetupCommand("/context")}
              @open-usage=${() => this.openSetupCommand("/usage")}
              @open-fast=${() => this.openSetupCommand("/fast")}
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
                      aria-label="MCP 서버"
                      @keydown=${(event: KeyboardEvent) => {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          this.closeMCPPanel();
                        }
                      }}
                    >
                      <header>
                        <strong>MCP 서버</strong>
                        <div class="mcp-actions">
                          <button
                            type="button"
                            ?disabled=${this.mcpLoading}
                            @click=${this.openMCPPanel}
                          >
                            새로고침
                          </button>
                          <button class="mcp-close" type="button" @click=${this.closeMCPPanel}>
                            닫기
                          </button>
                        </div>
                      </header>
                      <p>작업 폴더의 연결 점검 결과입니다.</p>
                      ${this.mcpLoading ? html`<p role="status">서버 상태 확인 중</p>` : null}
                      ${this.mcpError ? html`<p role="alert">Claude MCP 목록을 불러오지 못했습니다.</p>` : null}
                      <ul>
                        <li><span>metamong</span><span>앱에서 제공</span></li>
                        ${this.mcpServers
                          .filter(({ name }) => name !== "metamong")
                          .map(
                            (server) =>
                              html`<li>
                                <span>${server.name}</span
                                ><span>${mcpStateLabel[server.state] ?? "알 수 없음"}</span>
                              </li>`,
                          )}
                      </ul>
                      <button type="button" @click=${() => this.openSetupCommand("/mcp")}>
                        Claude에서 MCP 관리
                      </button>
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
                  aria-label="현재 세션 모델 변경"
                  aria-expanded=${this.modelPickerOpen ? "true" : "false"}
                  @click=${() => {
                    if (this.modelPickerOpen) this.modelPickerOpen = false;
                    else this.openModelPicker();
                  }}
                >
                  ${this.changingModel ? "모델 변경 중…" : modelTitle}
                  ${efforts.find(({ id }) => id === this.info.requested_effort)?.label ?? ""}
                </button>
                ${
                  this.modelPickerOpen
                    ? html`<div class="model-options" role="group" aria-label="Claude 모델">
                        <p>
                          권한 모드 ·
                          ${permissionModeLabels[this.info.permission_mode ?? ""] ?? "확인 전"}
                        </p>
                        ${
                          this.requestedPermissionMode &&
                          this.requestedPermissionMode !== this.info.permission_mode
                            ? html`<small role="status"
                                >${permissionModeLabels[this.requestedPermissionMode]} 요청됨 ·
                                Claude 확인 전</small
                              >`
                            : null
                        }
                        <label>
                          권한 모드 변경
                          <select
                            aria-label="권한 모드 변경"
                            ?disabled=${this.changingModel || !this.canChangeModel}
                            @change=${this.selectPermissionMode}
                          >
                            <option value="">모드 선택</option>
                            ${selectablePermissionModes.map((mode) => html`<option value=${mode}>${permissionModeLabels[mode]}</option>`)}
                          </select>
                        </label>
                        <button type="button" @click=${this.openPermissionModes}>
                          Claude에서 권한 모드 선택
                        </button>
                        <input
                          type="search"
                          aria-label="모델 검색"
                          placeholder="모델 검색"
                          .value=${this.modelQuery}
                          @input=${(event: Event) => (this.modelQuery = (event.target as HTMLInputElement).value)}
                          @keydown=${(event: KeyboardEvent) => {
                            if (event.key !== "Enter" || event.isComposing) return;
                            event.preventDefault();
                            if (filteredModels.length === 1)
                              void this.selectModel(filteredModels[0].id);
                          }}
                        />
                        ${!this.canChangeModel ? html`<p>Claude 응답이 끝난 뒤 모델을 바꿀 수 있습니다.</p>` : null}
                        ${!filteredModels.length ? html`<p role="status">검색 결과가 없습니다.</p>` : null}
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
                          <legend>추론 수준</legend>
                          ${efforts.map(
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
                          <legend>속도</legend>
                          <label
                            ><input
                              type="checkbox"
                              .checked=${this.draftFastMode}
                              @change=${(event: Event) => (this.draftFastMode = (event.target as HTMLInputElement).checked)}
                            />빠른 모드</label
                          >
                          <p>
                            Opus에서만 적용됩니다. 계정에서 사용 가능해야 하며 추가 비용이 발생할 수
                            있습니다.
                          </p>
                          ${this.info.fast_mode_requested ? html`<p role="status">빠른 모드 요청됨 · 적용 여부 미확인</p>` : null}
                          <button
                            type="button"
                            ?disabled=${this.changingModel || !this.canChangeModel}
                            @click=${() => {
                              this.modelPickerOpen = false;
                              void this.openSetupCommand("/fast");
                            }}
                          >
                            Claude에서 빠른 모드 확인
                          </button>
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
                                설정 적용
                              </button>`
                            : null
                        }
                        ${
                          this.info.status === "idle"
                            ? html`<button
                                type="button"
                                @click=${() => {
                                  this.modelPickerOpen = false;
                                  void this.openSetupCommand("/model");
                                }}
                              >
                                Claude에서 모델 선택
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

  private renderViewButton(view: View, label: string) {
    return html`<button
      type="button"
      aria-pressed=${this.view === view ? "true" : "false"}
      @click=${() => this.selectView(view)}
    >
      ${label}
    </button>`;
  }
}

customElements.define("metamong-session", MetamongSession);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-session": MetamongSession;
  }
}
