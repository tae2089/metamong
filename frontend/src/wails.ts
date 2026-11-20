// The only module that imports the Wails runtime and generated bindings.
// Tests and the e2e fake runtime replace this module alone, so it holds no
// logic beyond normalizing binding results (nil slices, status strings): each
// function is one binding call or one event subscription.
import { msg } from "@lit/localize";
import { Browser, Clipboard, Dialogs, Events, System } from "@wailsio/runtime";
import {
  API as CanvasAPI,
  Service as CanvasService,
  type APICall,
} from "../bindings/github.com/doodlincorp/metamong/internal/canvas";

export type { APICall };

export interface SurfaceReference {
  id: string;
  revision: number;
}
import {
  NotificationService,
  SessionService,
  TerminalService,
} from "../bindings/github.com/doodlincorp/metamong/internal/desktop";
import {
  ChatMessages,
  FormCancel,
  FormRejected,
  FormSubmit,
  InputClosed,
  LoginChanged,
  PermissionChanged,
  SessionChanged,
  SurfaceChanged,
  TerminalOutput,
} from "../bindings/events";
import type { PermissionRequest } from "../bindings/github.com/doodlincorp/metamong/internal/session";
import type { MCPServerStatus } from "../bindings/github.com/doodlincorp/metamong/internal/session";

export type { PermissionRequest };
export type { MCPServerStatus };

export async function listMCPServers(sessionId: string): Promise<MCPServerStatus[]> {
  return (await SessionService.MCPServers(sessionId)) ?? [];
}

export async function answerQuestion(
  sessionId: string,
  requestId: string,
  answers: Record<string, string[]>,
) {
  await SessionService.AnswerQuestion(sessionId, requestId, answers);
}

export async function listPermissions(sessionId: string): Promise<PermissionRequest[]> {
  return (await SessionService.Permissions(sessionId)) ?? [];
}

export async function resolvePermission(
  sessionId: string,
  requestId: string,
  decision: "allow" | "allow_session" | "deny",
  reason = "",
) {
  await SessionService.ResolvePermission(sessionId, requestId, decision, reason);
}

export async function setChatPermissions(sessionId: string, chat: boolean) {
  await SessionService.SetChatPermissions(sessionId, chat);
}

export function onPermissionsChanged(cb: (sessionId: string) => void): () => void {
  return Events.On(PermissionChanged, (ev) => cb(ev.data));
}

export type SurfaceKind = "a2ui" | "vega-lite";

/** Input state of a request_input form (spec §5.2). */
export type InputState = "waiting" | "submitted" | "cancelled" | "timeout";

/** How a request_input form ended: an InputState other than waiting. */
export type InputEnd = Exclude<InputState, "waiting">;

/** One input:closed event. */
export interface InputClose {
  surface_id: string;
  revision: number;
  status: InputEnd;
}

/** Mirrors Go surface.Surface. */
export interface Surface {
  id: string;
  kind: SurfaceKind;
  title?: string;
  payload: unknown;
  /** Store-assigned; higher is newer. */
  revision: number;
  /** Only on request_input forms. */
  input?: InputState;
  /** Grid placement the agent asked for (spec §4.9). */
  layout?: Layout;
  page?: string;
  display?: "card" | "panel";
}

/** A card's box on the 12-column canvas grid, in columns and rows. */
export interface Layout {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Session states (spec §4.4, §4.5). `closed` means the tab is gone. */
export type SessionStatus = "idle" | "working" | "blocked" | "done" | "exited" | "closed";

/** Mirrors Go desktop.SessionInfo, the session:changed payload. */
export interface SessionInfo {
  fast_mode_requested?: boolean;
  requested_model?: string;
  requested_effort?: string;
  session_id: string;
  title: string;
  status: SessionStatus;
  /** The app quit while Claude was replying; cleared on reopen (spec §4.8). */
  interrupted?: boolean;
  model_version?: string;
  can_fork?: boolean;
  permission_mode?: string;
  received_prompt_id?: string;
  completed_prompt_id?: string;
  completed_prompt_failed?: boolean;
  usage?: SessionUsage;
  chat_permissions?: boolean;
  /** Settings files found in the working directory (spec §4.2). */
  warnings: string[];
}

export interface SessionUsage {
  model?: { id: string };
  context_window?: { context_window_size: number; used_percentage?: number };
  rate_limits?: {
    five_hour?: { used_percentage: number; resets_at?: number };
    seven_day?: { used_percentage: number; resets_at?: number };
  };
}

/** Mirrors Go transcript.Message (spec §4.6). */
export interface ChatMessage {
  changed_paths?: string[];
  id: string;
  role: "user" | "assistant" | "system";
  kind: "text" | "tool" | "compact" | "context" | "thinking" | "tasks" | "background" | "limit";
  text: string;
  tool_name: string;
  completed?: boolean;
  input_fields?: string[];
  result_bytes?: number;
  context_input_tokens?: number;
  edit?: { file: string; before: string; after: string };
  tasks?: { id: string; text: string; status: string }[];
  /** Background commands and subagents still running. */
  background?: { id: string; name: string }[];
  detail?: string;
  output?: string;
  exit_code?: number | null;
  duration_ms?: number;
  links?: { title: string; url: string }[];
  change?: { file: string; added: number; removed: number } | null;
  /** When Claude recorded a text message, in UTC RFC 3339. */
  at?: string;
  is_error: boolean;
}

/** One chat:messages batch for a session. */
export interface ChatBatch {
  replace: boolean;
  messages: ChatMessage[];
}

function toInfo(s: {
  session_id: string;
  title: string;
  status: string;
  warnings: string[] | null;
}): SessionInfo {
  return { ...s, status: s.status as SessionStatus, warnings: s.warnings ?? [] };
}

/** Returns the open sessions in creation order. */
export async function listSessions(): Promise<SessionInfo[]> {
  return ((await SessionService.List()) ?? []).map(toInfo);
}

export async function interruptSession(sessionId: string): Promise<void> {
  await SessionService.Interrupt(sessionId);
}

/** Subscribes to session:changed and returns the unsubscribe function. */
export function onSessionChanged(cb: (s: SessionInfo) => void): () => void {
  return Events.On(SessionChanged, (ev) => cb(toInfo(ev.data)));
}

/** A login:changed payload (spec §4.2.1). url is set only while waiting. */
export interface LoginChange {
  state: "waiting" | "done" | "failed" | "cancelled";
  url: string;
}

/** Reports whether Claude Code has a login. */
export async function loginStatus(): Promise<boolean> {
  return SessionService.LoginStatus();
}

export async function startLogin(): Promise<void> {
  await SessionService.StartLogin();
}

export async function submitLoginCode(code: string): Promise<void> {
  await SessionService.SubmitLoginCode(code);
}

export async function cancelLogin(): Promise<void> {
  await SessionService.CancelLogin();
}

export function onLoginChanged(cb: (c: LoginChange) => void): () => void {
  return Events.On(LoginChanged, (ev) => cb(ev.data as LoginChange));
}

/** Returns the .mcp.json servers without a decision (spec §4.2.2). */
export async function pendingMCPServers(): Promise<string[]> {
  return (await SessionService.PendingMCPServers()) ?? [];
}

/** Stores whether a .mcp.json server may run in new sessions. */
export async function decideMCPServer(name: string, enabled: boolean): Promise<void> {
  await SessionService.DecideMCPServer(name, enabled);
}

/** Records that Claude trusts the work folder (spec §4.2.3). */
export async function trustWorkFolder(): Promise<void> {
  await SessionService.TrustWorkFolder();
}

/** Opens a page in the default browser: a login page from login:changed,
 * which Go limits to Anthropic hosts, or a web search link the chat checked. */
export async function openURL(url: string): Promise<void> {
  await Browser.OpenURL(url);
}

/** Starts a new session and returns its session_id. */
export async function newSession(model = ""): Promise<string> {
  return model ? SessionService.NewWithModel(model) : SessionService.New();
}

/** Starts a new agent for an exited session. */
export async function reopenSession(sessionId: string): Promise<void> {
  return SessionService.Reopen(sessionId);
}

export async function forkSession(sessionId: string, through?: string): Promise<string> {
  return through ? SessionService.ForkThrough(sessionId, through) : SessionService.Fork(sessionId);
}

export async function changeModel(
  sessionId: string,
  model: string,
  effort: string,
  fastMode: boolean,
): Promise<void> {
  await SessionService.ChangeModel(sessionId, model, effort, fastMode);
}

export async function changePermissionMode(sessionId: string, mode: string) {
  await SessionService.ChangePermissionMode(sessionId, mode);
}

/** Ends a session and removes its tab. */
export async function closeSession(sessionId: string): Promise<void> {
  return SessionService.Close(sessionId);
}

/** Pastes text into the session's terminal and submits it. */
export async function listCommandCatalog(sessionId: string) {
  return (await SessionService.CommandCatalog(sessionId)) ?? [];
}

export async function searchSessionFiles(sessionId: string, query: string) {
  return (await SessionService.SearchFiles(sessionId, query)) ?? [];
}

/**
 * Stores a file in the session's attachment folder and returns the absolute
 * path to append to the message (spec §4.6).
 */
export async function saveAttachment(sessionId: string, file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return SessionService.SaveAttachment(sessionId, file.name, btoa(binary));
}

export async function sendMessage(
  sessionId: string,
  text: string,
  receiptId?: string,
): Promise<void> {
  if (receiptId) return SessionService.SendTracked(sessionId, text, receiptId);
  return SessionService.Send(sessionId, text);
}

/** Returns the current conversation view of one session (spec §4.6). */
export async function listMessages(sessionId: string): Promise<ChatMessage[]> {
  return ((await SessionService.Messages(sessionId)) ?? []) as ChatMessage[];
}

export async function listSubagents(sessionId: string) {
  return (await SessionService.Subagents(sessionId)) ?? [];
}

export async function listSubagentMessages(sessionId: string, id: string): Promise<ChatMessage[]> {
  return ((await SessionService.SubagentMessages(sessionId, id)) ?? []) as ChatMessage[];
}

/** Returns the surfaces of one session in store order. */
export async function listSurfaces(sessionId: string): Promise<Surface[]> {
  return ((await CanvasService.Surfaces(sessionId)) ?? []) as Surface[];
}

export async function runCanvasAPI(call: APICall): Promise<unknown> {
  return CanvasAPI.Run(call);
}

export async function registerCanvasAPI(
  name: string,
  endpoint: string,
  query: string[],
  schema: string,
): Promise<void> {
  await CanvasAPI.Register(name, endpoint, query, schema);
}

export async function checkCanvasAPI(name: string, args: Record<string, unknown>): Promise<void> {
  await CanvasAPI.Check(name, args);
}

export async function deleteCanvasPage(
  sessionId: string,
  page: string,
  cards: SurfaceReference[],
): Promise<void> {
  await SessionService.DeleteCanvasPage(sessionId, page, cards);
}

export async function deleteCanvasCard(sessionId: string, card: SurfaceReference): Promise<void> {
  await SessionService.DeleteCanvasCard(sessionId, card);
}

export async function deleteCanvasPanel(sessionId: string, panel: SurfaceReference): Promise<void> {
  await SessionService.DeleteCanvasPanel(sessionId, panel);
}

export async function confirmCanvasDelete(title: string, message: string): Promise<boolean> {
  const remove = msg("Delete");
  const chosen = await Dialogs.Question({
    Title: title,
    Message: message,
    Buttons: [{ Label: msg("Cancel"), IsCancel: true, IsDefault: true }, { Label: remove }],
  });
  return chosen === remove;
}

export async function confirmConversationClear(): Promise<boolean> {
  const proceed = msg("Continue");
  const chosen = await Dialogs.Question({
    Title: msg("Clear the current conversation's context?"),
    Message: msg("A new conversation starts in the same tab. The current canvas stays usable."),
    Buttons: [{ Label: msg("Cancel"), IsDefault: true, IsCancel: true }, { Label: proceed }],
  });
  return chosen === proceed;
}

export async function undoCanvasDelete(sessionId: string): Promise<Surface[]> {
  return ((await SessionService.UndoCanvasDelete(sessionId)) ?? []) as Surface[];
}

/** Shows a macOS notification (spec §4.7). */
export async function notifyDesktop(title: string, body: string): Promise<void> {
  await NotificationService.Notify(title, body);
}

export async function copyCanvasRequest(text: string): Promise<void> {
  await Clipboard.SetText(text);
}

/** Subscribes to surface changes of every session. */
export function onSurfaceChanged(cb: (sessionId: string, s: Surface) => void): () => void {
  return Events.On(SurfaceChanged, (ev) => cb(ev.data.session_id, ev.data.surface as Surface));
}

/** Subscribes to input:closed of every session. */
export function onInputClosed(cb: (sessionId: string, c: InputClose) => void): () => void {
  return Events.On(InputClosed, (ev) =>
    cb(ev.data.session_id, {
      surface_id: ev.data.surface_id,
      revision: ev.data.revision,
      status: ev.data.status as InputEnd,
    }),
  );
}

/** Sends the values of a waiting form (form:submit). */
export async function submitForm(
  sessionId: string,
  surfaceId: string,
  revision: number,
  values: Record<string, unknown>,
): Promise<void> {
  await Events.Emit(FormSubmit, {
    session_id: sessionId,
    surface_id: surfaceId,
    revision,
    values,
  });
}

/** Cancels a waiting form (form:cancel). */
export async function cancelForm(
  sessionId: string,
  surfaceId: string,
  revision: number,
): Promise<void> {
  await Events.Emit(FormCancel, { session_id: sessionId, surface_id: surfaceId, revision });
}

/** Subscribes to form:rejected of every session. */
export function onFormRejected(
  cb: (sessionId: string, surfaceId: string, revision: number) => void,
): () => void {
  return Events.On(FormRejected, (ev) =>
    cb(ev.data.session_id, ev.data.surface_id, ev.data.revision),
  );
}

/** Subscribes to chat:messages of every session. */
export function onChatMessages(cb: (sessionId: string, b: ChatBatch) => void): () => void {
  return Events.On(ChatMessages, (ev) =>
    cb(ev.data.session_id, {
      replace: ev.data.replace,
      messages: (ev.data.messages ?? []) as ChatMessage[],
    }),
  );
}

/** Subscribes to terminal:output of every session. `data` is base64. */
export function onTerminalOutput(
  cb: (sessionId: string, data: string, end: number) => void,
): () => void {
  return Events.On(TerminalOutput, (ev) => cb(ev.data.session_id, ev.data.data, ev.data.end));
}

export async function terminalOutput(sessionId: string): Promise<{ data: string; end: number }> {
  return TerminalService.Output(sessionId);
}

/** Writes user input to the session's terminal. */
export async function writeTerminal(sessionId: string, data: string): Promise<void> {
  return TerminalService.Write(sessionId, data);
}

/** Sets the session's terminal size. */
export async function resizeTerminal(sessionId: string, cols: number, rows: number): Promise<void> {
  return TerminalService.Resize(sessionId, cols, rows);
}

/** Shows a native error dialog. */
export async function showError(title: string, message: string): Promise<void> {
  await Dialogs.Error({ Title: title, Message: message });
}

// The title bar lives in a shadow root, where the runtime's --wails-draggable
// check cannot see it, so the app sends the runtime's own window messages.

/** Starts a native window drag from the current mouse press. */
export function startWindowDrag(): void {
  System.invoke("wails:drag");
}

/** Zooms or restores the window, as a title bar double click does. */
export function toggleWindowZoom(): void {
  System.invoke("wails:drag:doubleclick");
}
