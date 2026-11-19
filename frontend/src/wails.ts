// The only module that imports the Wails runtime and generated bindings.
// Tests and the e2e fake runtime replace this module alone, so it holds no
// logic beyond normalizing binding results (nil slices, status strings): each
// function is one binding call or one event subscription.
import { Dialogs, Events, System } from "@wailsio/runtime";
import { Service as CanvasService } from "../bindings/github.com/doodlincorp/metamong/internal/canvas";
import {
  SessionService,
  TerminalService,
} from "../bindings/github.com/doodlincorp/metamong/internal/desktop";
import {
  ChatMessages,
  FormCancel,
  FormRejected,
  FormSubmit,
  InputClosed,
  SessionChanged,
  SurfaceChanged,
  TerminalOutput,
} from "../bindings/events";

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
  session_id: string;
  title: string;
  status: SessionStatus;
  /** Settings files found in the working directory (spec §4.2). */
  warnings: string[];
}

/** Mirrors Go transcript.Message (spec §4.6). */
export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  kind: "text" | "tool";
  text: string;
  tool_name: string;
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

/** Subscribes to session:changed and returns the unsubscribe function. */
export function onSessionChanged(cb: (s: SessionInfo) => void): () => void {
  return Events.On(SessionChanged, (ev) => cb(toInfo(ev.data)));
}

/** Starts a new session and returns its session_id. */
export async function newSession(): Promise<string> {
  return SessionService.New();
}

/** Starts a new agent for an exited session. */
export async function reopenSession(sessionId: string): Promise<void> {
  return SessionService.Reopen(sessionId);
}

/** Ends a session and removes its tab. */
export async function closeSession(sessionId: string): Promise<void> {
  return SessionService.Close(sessionId);
}

/** Pastes text into the session's terminal and submits it. */
export async function sendMessage(sessionId: string, text: string): Promise<void> {
  return SessionService.Send(sessionId, text);
}

/** Returns the current conversation view of one session (spec §4.6). */
export async function listMessages(sessionId: string): Promise<ChatMessage[]> {
  return ((await SessionService.Messages(sessionId)) ?? []) as ChatMessage[];
}

/** Returns the surfaces of one session in store order. */
export async function listSurfaces(sessionId: string): Promise<Surface[]> {
  return ((await CanvasService.Surfaces(sessionId)) ?? []) as Surface[];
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
export function onTerminalOutput(cb: (sessionId: string, data: string) => void): () => void {
  return Events.On(TerminalOutput, (ev) => cb(ev.data.session_id, ev.data.data));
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
