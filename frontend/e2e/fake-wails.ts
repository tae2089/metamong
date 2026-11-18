// Fake of src/wails.ts for e2e. It follows the Go contract (spec §4.5): event
// payload shapes, session:changed before New returns, closed removes the tab.
// Tests drive it through window.__metamong and read what the UI called.
import type {
  ChatBatch,
  ChatMessage,
  InputClose,
  InputEnd,
  SessionInfo,
  Surface,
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
  writes: { sessionId: string; data: string }[];
  resizes: { sessionId: string; cols: number; rows: number }[];
  sent: { sessionId: string; text: string }[];
  closed: string[];
  reopened: string[];
  errors: { title: string; message: string }[];
  submits: { sessionId: string; surfaceId: string; revision: number; values: unknown }[];
  cancels: { sessionId: string; surfaceId: string; revision: number }[];
};

/** When set, writeTerminal rejects with this message. */
let writeFailure = "";

const sessionListeners = new Set<(s: SessionInfo) => void>();
const surfaceListeners = new Set<(sessionId: string, s: Surface) => void>();
const chatListeners = new Set<(sessionId: string, b: ChatBatch) => void>();
const outputListeners = new Set<(sessionId: string, data: string) => void>();
const closeListeners = new Set<(sessionId: string, c: InputClose) => void>();
const sessions: SessionInfo[] = [];
const surfaces = new Map<string, Surface[]>();
/** The conversation view per session, kept with the same batch rules as Go. */
const conversations = new Map<string, ChatMessage[]>();
let nextId = 1;

const calls: Calls = {
  writes: [],
  resizes: [],
  sent: [],
  closed: [],
  reopened: [],
  errors: [],
  submits: [],
  cancels: [],
};

/**
 * Ends a waiting form like the Go store: only the same revision changes, the
 * stored input changes first, then input:closed goes out.
 */
function closeInput(sessionId: string, surfaceId: string, revision: number, status: InputEnd) {
  const list = surfaces.get(sessionId) ?? [];
  const i = list.findIndex((x) => x.id === surfaceId);
  if (i === -1 || list[i].revision !== revision || list[i].input !== "waiting") return;
  // Go hands out copies; never change an object the UI already holds.
  list[i] = { ...list[i], input: status };
  closeListeners.forEach((cb) => cb(sessionId, { surface_id: surfaceId, revision, status }));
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
      /** Publishes terminal:output; text is base64-encoded here. */
      output(sessionId: string, text: string): void;
      /** Makes writeTerminal reject with message; empty restores success. */
      failWrites(message: string): void;
      /** Ends a waiting form, as a timeout or a closed session does. */
      inputClosed(sessionId: string, surfaceId: string, revision: number, status: InputEnd): void;
    };
  }
}

window.__metamong = {
  calls,
  session: changed,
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
    outputListeners.forEach((cb) => cb(sessionId, data));
  },
  failWrites: (message) => {
    writeFailure = message;
  },
  inputClosed: closeInput,
};

export async function listSessions(): Promise<SessionInfo[]> {
  return sessions.map((s) => ({ ...s }));
}

export function onSessionChanged(cb: (s: SessionInfo) => void): () => void {
  sessionListeners.add(cb);
  return () => sessionListeners.delete(cb);
}

export async function newSession(): Promise<string> {
  const id = `s${nextId++}`;
  changed({ session_id: id, title: "새 세션", status: "idle", warnings: [] });
  return id;
}

export async function reopenSession(sessionId: string): Promise<void> {
  calls.reopened.push(sessionId);
}

export async function closeSession(sessionId: string): Promise<void> {
  calls.closed.push(sessionId);
  const s = sessions.find((x) => x.session_id === sessionId);
  if (s) changed({ ...s, status: "closed" });
}

export async function sendMessage(sessionId: string, text: string): Promise<void> {
  calls.sent.push({ sessionId, text });
}

export async function listMessages(sessionId: string): Promise<ChatMessage[]> {
  return [...(conversations.get(sessionId) ?? [])];
}

export async function listSurfaces(sessionId: string): Promise<Surface[]> {
  return [...(surfaces.get(sessionId) ?? [])];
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
  closeInput(sessionId, surfaceId, revision, "submitted");
}

export async function cancelForm(
  sessionId: string,
  surfaceId: string,
  revision: number,
): Promise<void> {
  calls.cancels.push({ sessionId, surfaceId, revision });
  closeInput(sessionId, surfaceId, revision, "cancelled");
}

export function onChatMessages(cb: (sessionId: string, b: ChatBatch) => void): () => void {
  chatListeners.add(cb);
  return () => chatListeners.delete(cb);
}

export function onTerminalOutput(cb: (sessionId: string, data: string) => void): () => void {
  outputListeners.add(cb);
  return () => outputListeners.delete(cb);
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
