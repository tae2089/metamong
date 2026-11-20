// Fake of src/wails.ts for e2e. It follows the Go contract (spec §4.5): event
// payload shapes, session:changed before New returns, closed removes the tab.
// Tests drive it through window.__metamong and read what the UI called.
import type {
  APICall,
  ChatBatch,
  ChatMessage,
  InputClose,
  InputEnd,
  LoginChange,
  PermissionRequest,
  SessionInfo,
  Surface,
  SurfaceReference,
} from "../src/wails";

export type {
  ChatBatch,
  ChatMessage,
  InputClose,
  InputEnd,
  InputState,
  SessionInfo,
  SessionStatus,
  Surface,
  SurfaceKind,
} from "../src/wails";

type Calls = {
  modelChanges: { sessionId: string; model: string; effort: string; fastMode: boolean }[];
  answers: { sessionId: string; requestId: string; answers: Record<string, string[]> }[];
  decisions: {
    sessionId: string;
    requestId: string;
    decision: "allow" | "allow_session" | "deny";
    reason: string;
  }[];
  api: APICall[];
  copied: string[];
  /** Desktop notifications sent, in order. */
  alerts: { title: string; body: string }[];
  writes: { sessionId: string; data: string }[];
  resizes: { sessionId: string; cols: number; rows: number }[];
  sent: { sessionId: string; text: string }[];
  lastReceiptId?: string;
  closed: string[];
  reopened: string[];
  forks: { sessionId: string; through?: string }[];
  errors: { title: string; message: string }[];
  submits: { sessionId: string; surfaceId: string; revision: number; values: unknown }[];
  cancels: { sessionId: string; surfaceId: string; revision: number }[];
  /** Login calls in order: "start", "code <code>", "cancel". */
  login: string[];
  /** URLs the UI asked the system browser to open. */
  opened: string[];
};

/** When set, writeTerminal rejects with this message. */
let writeFailure = "";
/** When set, every form submit and cancel is rejected. */
let rejectAll = false;
let allowCanvasDelete = true;
let allowConversationClear = true;
let failCanvasAPI = false;
let failTerminalRestore = false;
/** Claude Code has a login unless the page opens with ?logged-out=1. */
let loggedIn = new URLSearchParams(location.search).get("logged-out") !== "1";
let loginRunning = false;
const loginListeners = new Set<(c: LoginChange) => void>();

const sessionListeners = new Set<(s: SessionInfo) => void>();
const surfaceListeners = new Set<(sessionId: string, s: Surface) => void>();
const chatListeners = new Set<(sessionId: string, b: ChatBatch) => void>();
const permissionListeners = new Set<(sessionId: string) => void>();
const permissions = new Map<string, PermissionRequest[]>();
const outputListeners = new Set<(sessionId: string, data: string, end: number) => void>();
const terminalStreams = new Map<string, string>();
const closeListeners = new Set<(sessionId: string, c: InputClose) => void>();
const rejectListeners = new Set<(sessionId: string, surfaceId: string, revision: number) => void>();
const sessions: SessionInfo[] = [];
const surfaces = new Map<string, Surface[]>();
/** The conversation view per session, kept with the same batch rules as Go. */
const conversations = new Map<string, ChatMessage[]>();
let nextId = 1;

const calls: Calls = {
  modelChanges: [],
  answers: [],
  decisions: [],
  api: [],
  copied: [],
  alerts: [],
  writes: [],
  resizes: [],
  sent: [],
  closed: [],
  reopened: [],
  forks: [],
  errors: [],
  submits: [],
  cancels: [],
  login: [],
  opened: [],
};

/**
 * Ends a waiting form like the Go store: only the same revision changes, the
 * stored input changes first, then input:closed goes out. Returns whether a
 * form ended.
 */
function closeInput(
  sessionId: string,
  surfaceId: string,
  revision: number,
  status: InputEnd,
): boolean {
  const list = surfaces.get(sessionId) ?? [];
  const i = list.findIndex((x) => x.id === surfaceId);
  if (i === -1 || list[i].revision !== revision || list[i].input !== "waiting") return false;
  // Go hands out copies; never change an object the UI already holds.
  list[i] = { ...list[i], input: status };
  closeListeners.forEach((cb) => cb(sessionId, { surface_id: surfaceId, revision, status }));
  return true;
}

/** Ends a form from a form action like Go, or sends form:rejected. */
function endFromForm(sessionId: string, surfaceId: string, revision: number, status: InputEnd) {
  if (!rejectAll && closeInput(sessionId, surfaceId, revision, status)) return;
  // Go emits form:rejected on its own goroutine, after the frontend emit returns.
  setTimeout(() => rejectListeners.forEach((cb) => cb(sessionId, surfaceId, revision)), 0);
}

function changed(s: SessionInfo) {
  const i = sessions.findIndex((x) => x.session_id === s.session_id);
  if (s.status === "closed") {
    if (i !== -1) sessions.splice(i, 1);
  } else if (i === -1) {
    sessions.push(s);
  } else {
    sessions[i] = s;
  }
  sessionListeners.forEach((cb) => cb({ ...s }));
}

declare global {
  interface Window {
    __metamong: {
      calls: Calls;
      /** Publishes session:changed. */
      session(s: SessionInfo): void;
      /** Publishes surface:changed for a session. */
      surface(sessionId: string, s: Surface): void;
      /** Publishes chat:messages for a session. */
      chat(sessionId: string, b: ChatBatch): void;
      permissions(sessionId: string, requests: PermissionRequest[]): void;
      /** Publishes terminal:output; text is base64-encoded here. */
      output(sessionId: string, text: string): void;
      /** Makes writeTerminal reject with message; empty restores success. */
      failWrites(message: string): void;
      /** Ends a waiting form, as a timeout or a closed session does. */
      inputClosed(sessionId: string, surfaceId: string, revision: number, status: InputEnd): void;
      /** While on, every form submit and cancel gets form:rejected. */
      rejectForms(on: boolean): void;
      allowCanvasDelete(on: boolean): void;
      allowConversationClear(on: boolean): void;
      failCanvasAPI(on: boolean): void;
      /** While on, reading earlier terminal output rejects. */
      failTerminalRestore(on: boolean): void;
    };
  }
}

window.__metamong = {
  calls,
  session: changed,
  permissions: (sessionId, requests) => {
    permissions.set(sessionId, requests);
    permissionListeners.forEach((cb) => cb(sessionId));
  },
  surface: (sessionId, s) => {
    const list = surfaces.get(sessionId) ?? [];
    const i = list.findIndex((x) => x.id === s.id);
    if (i === -1) list.push({ ...s });
    else list[i] = { ...s };
    surfaces.set(sessionId, list);
    surfaceListeners.forEach((cb) => cb(sessionId, s));
  },
  chat: (sessionId, b) => {
    const view = b.replace ? [] : [...(conversations.get(sessionId) ?? [])];
    for (const m of b.messages) {
      const i = view.findIndex((x) => x.id === m.id);
      if (i === -1) view.push(m);
      else view[i] = m;
    }
    conversations.set(sessionId, view);
    chatListeners.forEach((cb) => cb(sessionId, b));
  },
  output: (sessionId, text) => {
    const bytes = new TextEncoder().encode(text);
    const data = btoa(String.fromCharCode(...bytes));
    const stream = (terminalStreams.get(sessionId) ?? "") + atob(data);
    terminalStreams.set(sessionId, stream);
    outputListeners.forEach((cb) => cb(sessionId, data, stream.length));
  },
  failWrites: (message) => {
    writeFailure = message;
  },
  inputClosed: (sessionId, surfaceId, revision, status) => {
    closeInput(sessionId, surfaceId, revision, status);
  },
  rejectForms: (on) => {
    rejectAll = on;
  },
  allowCanvasDelete: (on) => {
    allowCanvasDelete = on;
  },
  allowConversationClear: (on) => {
    allowConversationClear = on;
  },
  failCanvasAPI: (on) => {
    failCanvasAPI = on;
  },
  failTerminalRestore: (on) => {
    failTerminalRestore = on;
  },
};

export async function listSessions(): Promise<SessionInfo[]> {
  return sessions.map((s) => ({ ...s }));
}

export function onSessionChanged(cb: (s: SessionInfo) => void): () => void {
  sessionListeners.add(cb);
  return () => sessionListeners.delete(cb);
}

function loginChanged(c: LoginChange) {
  loginListeners.forEach((cb) => cb({ ...c }));
}

function loginRequired(): Error {
  return new Error("claude login required", { cause: { code: "login_required" } });
}

export async function loginStatus(): Promise<boolean> {
  return loggedIn;
}

/** Like Go: a second start while one runs does nothing; the URL comes after waiting. */
export async function startLogin(): Promise<void> {
  calls.login.push("start");
  if (loginRunning) return;
  loginRunning = true;
  loginChanged({ state: "waiting", url: "" });
  setTimeout(() => {
    if (loginRunning)
      loginChanged({ state: "waiting", url: "https://claude.com/cai/oauth/authorize?state=e2e" });
  }, 0);
}

/** The code "rejected" ends the login without a login, as a refused code does. */
export async function submitLoginCode(code: string): Promise<void> {
  calls.login.push(`code ${code}`);
  if (!loginRunning) throw new Error("no login running", { cause: { code: "login_not_running" } });
  loginRunning = false;
  loggedIn = code !== "rejected";
  setTimeout(() => loginChanged({ state: loggedIn ? "done" : "failed", url: "" }), 0);
}

export async function cancelLogin(): Promise<void> {
  calls.login.push("cancel");
  if (!loginRunning) return;
  loginRunning = false;
  setTimeout(() => loginChanged({ state: "cancelled", url: "" }), 0);
}

/** The E2E work folder has no .mcp.json, so no server waits for a decision (spec §4.2.2). */
export async function pendingMCPServers(): Promise<string[]> {
  return [];
}

export async function decideMCPServer(name: string): Promise<void> {
  throw new Error(`unknown mcp server: "${name}"`, { cause: { code: "unknown_mcp_server" } });
}
/** The E2E run is not asked for folder trust (spec §4.2.3). */
export async function trustWorkFolder(): Promise<void> {
  throw new Error("folder trust unavailable", { cause: { code: "folder_trust_unavailable" } });
}

export function onLoginChanged(cb: (c: LoginChange) => void): () => void {
  loginListeners.add(cb);
  return () => loginListeners.delete(cb);
}

export async function openURL(url: string): Promise<void> {
  calls.opened.push(url);
}

export async function newSession(): Promise<string> {
  if (!loggedIn) throw loginRequired();
  const id = `s${nextId++}`;
  changed({ session_id: id, title: "새 세션", status: "idle", warnings: [] });
  return id;
}

export async function reopenSession(sessionId: string): Promise<void> {
  if (!loggedIn) throw loginRequired();
  calls.reopened.push(sessionId);
}

export async function changeModel(
  sessionId: string,
  model: string,
  effort: string,
  fastMode: boolean,
): Promise<void> {
  calls.modelChanges.push({ sessionId, model, effort, fastMode });
  const session = sessions.find((item) => item.session_id === sessionId);
  if (session)
    changed({
      ...session,
      requested_model: model,
      requested_effort: effort,
      fast_mode_requested: fastMode,
    });
}

export async function closeSession(sessionId: string): Promise<void> {
  calls.closed.push(sessionId);
  const s = sessions.find((x) => x.session_id === sessionId);
  if (s) changed({ ...s, status: "closed" });
}

export async function sendMessage(
  sessionId: string,
  text: string,
  receiptId?: string,
): Promise<void> {
  calls.sent.push({ sessionId, text });
  calls.lastReceiptId = receiptId;
}

export async function saveAttachment(sessionId: string, file: File): Promise<string> {
  return `/tmp/metamong-attachments/${sessionId}/${file.name}`;
}

export async function interruptSession(sessionId: string): Promise<void> {
  calls.writes.push({ sessionId, data: "\x1b" });
}

export async function listMessages(sessionId: string): Promise<ChatMessage[]> {
  return [...(conversations.get(sessionId) ?? [])];
}

export async function listSubagents() {
  return [];
}

export async function listSubagentMessages(): Promise<ChatMessage[]> {
  return [];
}

export async function listPermissions(sessionId: string): Promise<PermissionRequest[]> {
  return [...(permissions.get(sessionId) ?? [])];
}

export async function listCommandCatalog() {
  return [{ name: "order-check", kind: "skill", description: "Check an order" }];
}

export async function changePermissionMode() {
  return undefined;
}

export async function forkSession(sessionId: string, through?: string) {
  calls.forks.push({ sessionId, through });
  return newSession();
}

export async function searchSessionFiles() {
  return ["orders.txt"];
}

export async function listMCPServers() {
  return [{ name: "example", state: "connected" }];
}

export async function answerQuestion(
  sessionId: string,
  requestId: string,
  answers: Record<string, string[]>,
) {
  calls.answers.push({ sessionId, requestId, answers });
  window.__metamong.permissions(
    sessionId,
    (permissions.get(sessionId) ?? []).filter(({ id }) => id !== requestId),
  );
}

export async function resolvePermission(
  sessionId: string,
  requestId: string,
  decision: "allow" | "allow_session" | "deny",
  reason = "",
) {
  const requests = permissions.get(sessionId) ?? [];
  if (!requests.some(({ id }) => id === requestId)) throw new Error("Permission expired");
  calls.decisions.push({ sessionId, requestId, decision, reason });
  window.__metamong.permissions(
    sessionId,
    requests.filter(({ id }) => id !== requestId),
  );
}

export async function setChatPermissions(sessionId: string, chat: boolean) {
  if (!chat) window.__metamong.permissions(sessionId, []);
}

export function onPermissionsChanged(cb: (sessionId: string) => void): () => void {
  permissionListeners.add(cb);
  return () => permissionListeners.delete(cb);
}

export async function listSurfaces(sessionId: string): Promise<Surface[]> {
  return [...(surfaces.get(sessionId) ?? [])];
}

export function deleteCanvasPage(
  sessionId: string,
  page: string,
  cards: SurfaceReference[],
): Promise<void> {
  const ids = new Set(cards.map((card) => card.id));
  const list = surfaces.get(sessionId) ?? [];
  deleteSurfaces(sessionId, list, (s) => (s.page ?? "") === page && ids.has(s.id));
  return Promise.resolve();
}

export function deleteCanvasCard(sessionId: string, card: SurfaceReference): Promise<void> {
  const list = surfaces.get(sessionId) ?? [];
  deleteSurfaces(sessionId, list, (s) => s.id === card.id && s.display !== "panel");
  return Promise.resolve();
}

export function deleteCanvasPanel(sessionId: string, panel: SurfaceReference): Promise<void> {
  const list = surfaces.get(sessionId) ?? [];
  deleteSurfaces(sessionId, list, (s) => s.id === panel.id && s.display === "panel");
  return Promise.resolve();
}

const deletedSurfaces = new Map<string, Surface[]>();

function deleteSurfaces(sessionId: string, list: Surface[], matches: (s: Surface) => boolean) {
  deletedSurfaces.set(sessionId, list.filter(matches));
  surfaces.set(
    sessionId,
    list.filter((s) => !matches(s)),
  );
}

export function undoCanvasDelete(sessionId: string): Promise<Surface[]> {
  const deleted = deletedSurfaces.get(sessionId) ?? [];
  const current = surfaces.get(sessionId) ?? [];
  let revision = Math.max(0, ...[...deleted, ...current].map((s) => s.revision));
  const restored = deleted.map((s) => ({ ...s, revision: ++revision }));
  deletedSurfaces.delete(sessionId);
  surfaces.set(sessionId, [...current, ...restored]);
  return Promise.resolve(restored);
}

export function confirmCanvasDelete(): Promise<boolean> {
  return Promise.resolve(allowCanvasDelete);
}

export async function confirmConversationClear(): Promise<boolean> {
  return allowConversationClear;
}

export function runCanvasAPI(call: APICall): Promise<unknown> {
  calls.api.push(call);
  if (failCanvasAPI) return Promise.reject(new Error("배송 상태를 조회하지 못했습니다."));
  return Promise.resolve({ status: "shipped" });
}

export function registerCanvasAPI(): Promise<void> {
  return Promise.resolve();
}

export function checkCanvasAPI(): Promise<void> {
  return Promise.resolve();
}

export function notifyDesktop(title: string, body: string): Promise<void> {
  calls.alerts.push({ title, body });
  return Promise.resolve();
}

export function copyCanvasRequest(text: string): Promise<void> {
  calls.copied.push(text);
  return Promise.resolve();
}

export function onSurfaceChanged(cb: (sessionId: string, s: Surface) => void): () => void {
  surfaceListeners.add(cb);
  return () => surfaceListeners.delete(cb);
}

export function onInputClosed(cb: (sessionId: string, c: InputClose) => void): () => void {
  closeListeners.add(cb);
  return () => closeListeners.delete(cb);
}

export async function submitForm(
  sessionId: string,
  surfaceId: string,
  revision: number,
  values: Record<string, unknown>,
): Promise<void> {
  calls.submits.push({ sessionId, surfaceId, revision, values });
  endFromForm(sessionId, surfaceId, revision, "submitted");
}

export async function cancelForm(
  sessionId: string,
  surfaceId: string,
  revision: number,
): Promise<void> {
  calls.cancels.push({ sessionId, surfaceId, revision });
  endFromForm(sessionId, surfaceId, revision, "cancelled");
}

export function onFormRejected(
  cb: (sessionId: string, surfaceId: string, revision: number) => void,
): () => void {
  rejectListeners.add(cb);
  return () => rejectListeners.delete(cb);
}

export function onChatMessages(cb: (sessionId: string, b: ChatBatch) => void): () => void {
  chatListeners.add(cb);
  return () => chatListeners.delete(cb);
}

export function onTerminalOutput(
  cb: (sessionId: string, data: string, end: number) => void,
): () => void {
  outputListeners.add(cb);
  return () => outputListeners.delete(cb);
}

export async function terminalOutput(sessionId: string): Promise<{ data: string; end: number }> {
  if (failTerminalRestore) throw new Error("terminal output unavailable");
  const stream = terminalStreams.get(sessionId) ?? "";
  return { data: btoa(stream), end: stream.length };
}

export async function writeTerminal(sessionId: string, data: string): Promise<void> {
  if (writeFailure) throw new Error(writeFailure);
  calls.writes.push({ sessionId, data });
}

export async function resizeTerminal(sessionId: string, cols: number, rows: number): Promise<void> {
  calls.resizes.push({ sessionId, cols, rows });
}

export async function showError(title: string, message: string): Promise<void> {
  calls.errors.push({ title, message });
}

export function startWindowDrag(): void {}

export function toggleWindowZoom(): void {}
