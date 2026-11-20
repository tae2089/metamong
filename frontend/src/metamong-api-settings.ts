import { LitElement, css, html } from "lit";
import { controls } from "./styles";
import { checkCanvasAPI, registerCanvasAPI } from "./wails";

export class MetamongAPISettings extends LitElement {
  static override styles = [
    controls,
    css`
      dialog {
        width: min(28rem, 85vw);
        max-height: 85vh;
        color: var(--mm-text);
        background: var(--mm-surface);
        border: 1px solid var(--mm-border-strong);
        border-radius: var(--mm-radius);
      }
      dialog::backdrop {
        background: rgb(0 0 0 / 55%);
      }
      form,
      label {
        display: grid;
        gap: 6px;
      }
      form + form {
        margin-top: 16px;
      }
      input,
      textarea {
        font: inherit;
        color: inherit;
        background: var(--mm-pane);
        border: 1px solid var(--mm-border-strong);
        border-radius: 4px;
        padding: 5px 8px;
      }
      header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 12px;
      }
      h2 {
        margin: 0;
        font-size: 16px;
      }
      [role="alert"] {
        color: var(--mm-danger);
      }
    `,
  ];

  static override properties = {
    pending: { state: true },
    message: { state: true },
    failed: { state: true },
  };

  declare pending: boolean;
  declare message: string;
  declare failed: boolean;

  constructor() {
    super();
    this.pending = false;
    this.message = "";
    this.failed = false;
  }

  open() {
    this.renderRoot.querySelector("dialog")?.showModal();
  }

  private async submit(event: SubmitEvent, check: boolean) {
    event.preventDefault();
    if (this.pending || !(event.currentTarget instanceof HTMLFormElement)) return;
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get("name") ?? "").trim();
    this.pending = true;
    this.message = "";
    this.failed = false;
    try {
      if (check) {
        const args: unknown = JSON.parse(String(fields.get("arguments") ?? ""));
        if (!args || typeof args !== "object" || Array.isArray(args)) {
          throw new Error("시험 인자는 JSON 객체여야 합니다.");
        }
        await checkCanvasAPI(name, args as Record<string, unknown>);
        this.message = "연결과 응답 형식을 확인했습니다.";
      } else {
        const endpoint = String(fields.get("url") ?? "").trim();
        const query = String(fields.get("query") ?? "")
          .split(",")
          .map((key) => key.trim())
          .filter(Boolean);
        await registerCanvasAPI(name, endpoint, query, String(fields.get("schema") ?? ""));
        this.message = "API 작업을 등록했습니다.";
      }
    } catch (error) {
      this.failed = true;
      this.message =
        error instanceof SyntaxError
          ? "시험 인자 JSON이 올바르지 않습니다."
          : error instanceof Error
            ? error.message
            : "API 설정을 처리하지 못했습니다.";
    } finally {
      this.pending = false;
    }
  }

  override render() {
    return html`<dialog aria-labelledby="api-settings-title">
      <header>
        <h2 id="api-settings-title">캔버스 API 설정</h2>
        <form method="dialog"><button type="submit" aria-label="API 설정 닫기">×</button></form>
      </header>
      <form @submit=${(event: SubmitEvent) => this.submit(event, false)}>
        <label>등록 이름 <input name="name" required placeholder="orders.getDetail" /></label>
        <label>GET URL <input name="url" type="url" required /></label>
        <label>쿼리 키 (쉼표로 구분) <input name="query" placeholder="orderId" /></label>
        <label>응답 JSON Schema <textarea name="schema" required rows="3"></textarea></label>
        <button type="submit" class="outline" ?disabled=${this.pending}>API 등록</button>
      </form>
      <form @submit=${(event: SubmitEvent) => this.submit(event, true)}>
        <label>시험할 작업 이름 <input name="name" required /></label>
        <label>시험 인자 (JSON) <textarea name="arguments" required rows="2">{} </textarea></label>
        <button type="submit" class="outline" ?disabled=${this.pending}>연결 확인</button>
      </form>
      ${this.pending ? html`<p role="status">처리 중…</p>` : null}
      ${this.message ? html`<p role=${this.failed ? "alert" : "status"}>${this.message}</p>` : null}
    </dialog>`;
  }
}

customElements.define("metamong-api-settings", MetamongAPISettings);

declare global {
  interface HTMLElementTagNameMap {
    "metamong-api-settings": MetamongAPISettings;
  }
}
