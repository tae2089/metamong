// Fake Wails runtime for Playwright E2E tests (replaces src/wails.ts via Vite alias).
import type {
  APICall,
  ChatBatch,
  ChatMessage,
  ComposerCommand,
  DiffLine,
  ForkMessage,
  InputClose,
  InputEnd,
  InputState,
  Layout,
  Mod,
  ModStatusView,
  ModType,
  ModelOption,
  PermissionRequest,
  SessionInfo,
  SessionStatus,
  SessionUsage,
  Surface,
  SurfaceKind,
  SurfaceReference,
  ToolCallItem,
  UsageInfo,
} from "../src/lib/wails";

export type {
  APICall,
  ChatBatch,
  ChatMessage,
  ComposerCommand,
  DiffLine,
  ForkMessage,
  InputClose,
  InputEnd,
  InputState,
  Layout,
  Mod,
  ModStatusView,
  ModType,
  ModelOption,
  PermissionRequest,
  SessionInfo,
  SessionStatus,
  SessionUsage,
  Surface,
  SurfaceKind,
  SurfaceReference,
  ToolCallItem,
  UsageInfo,
};

interface SubmitCall {
  sessionId: string;
  surfaceId: string;
  revision: number;
  values: Record<string, unknown>;
}

interface CancelCall {
  sessionId: string;
  surfaceId: string;
  revision: number;
}

const sessions: SessionInfo[] = [];
const surfacesBySession = new Map<string, Surface[]>();
const messagesBySession = new Map<string, ChatMessage[]>();
const permissionsBySession = new Map<string, PermissionRequest[]>();
let nextId = 1;
let rejectFormsFlag = false;

const sessionListeners = new Set<(s: SessionInfo) => void>();
const surfaceListeners = new Set<(sid: string, s: Surface) => void>();
const inputClosedListeners = new Set<(sid: string, c: InputClose) => void>();
const formRejectedListeners = new Set<(sid: string, id: string, rev: number) => void>();
const chatListeners = new Set<(sid: string, b: ChatBatch) => void>();
const permListeners = new Set<(sid: string) => void>();

const calls = {
  submits: [] as SubmitCall[],
  cancels: [] as CancelCall[],
  sent: [] as { sessionId: string; text: string }[],
  models: [] as { sessionId: string; provider: string; modelId: string; thinkingLevel: string }[],
  resolvedPermissions: [] as {
    sessionId: string;
    requestId: string;
    decision: string;
    reason: string;
  }[],
};

function emitSession(s: SessionInfo): void {
  const idx = sessions.findIndex((x) => x.session_id === s.session_id);
  if (s.status === "closed") {
    if (idx >= 0) sessions.splice(idx, 1);
  } else if (idx >= 0) {
    sessions[idx] = s;
  } else {
    sessions.push(s);
  }
  for (const cb of sessionListeners) cb(s);
}

declare global {
  interface Window {
    __metamong: {
      calls: typeof calls;
      session: (s: SessionInfo) => void;
      surface: (sessionId: string, s: Surface) => void;
      inputClosed: (
        sessionId: string,
        surfaceId: string,
        revision: number,
        status: InputEnd,
      ) => void;
      rejectForms: (reject: boolean) => void;
      chat: (sessionId: string, batch: ChatBatch) => void;
      permissions: (sessionId: string, perms: PermissionRequest[]) => void;
    };
  }
}

window.__metamong = {
  calls,
  session(s: SessionInfo) {
    emitSession(s);
  },
  surface(sessionId: string, s: Surface) {
    const list = surfacesBySession.get(sessionId) ?? [];
    const idx = list.findIndex((x) => x.id === s.id);
    if (idx >= 0) list[idx] = s;
    else list.push(s);
    surfacesBySession.set(sessionId, list);
    for (const cb of surfaceListeners) cb(sessionId, s);
  },
  inputClosed(sessionId: string, surfaceId: string, revision: number, status: InputEnd) {
    const list = surfacesBySession.get(sessionId) ?? [];
    const idx = list.findIndex((x) => x.id === surfaceId && x.revision === revision);
    if (idx >= 0) list[idx] = { ...list[idx], input: status };
    for (const cb of inputClosedListeners)
      cb(sessionId, { surface_id: surfaceId, revision, status });
  },
  rejectForms(reject: boolean) {
    rejectFormsFlag = reject;
  },
  chat(sessionId: string, batch: ChatBatch) {
    const prev = messagesBySession.get(sessionId) ?? [];
    messagesBySession.set(sessionId, batch.replace ? batch.messages : [...prev, ...batch.messages]);
    for (const cb of chatListeners) cb(sessionId, batch);
  },
  permissions(sessionId: string, perms: PermissionRequest[]) {
    permissionsBySession.set(sessionId, perms);
    for (const cb of permListeners) cb(sessionId);
  },
};

export async function listSessions(): Promise<SessionInfo[]> {
  return [...sessions];
}

export async function newSession(provider = "", modelId = "", thinkingLevel = ""): Promise<string> {
  const id = `s${nextId++}`;
  const info: SessionInfo = {
    session_id: id,
    title: "",
    status: "idle",
    provider: provider || "anthropic",
    model_id: modelId || "claude-sonnet-4",
    model_name: modelId || "Claude Sonnet 4",
    thinking_level: thinkingLevel || "medium",
    permission_mode: "auto",
    warnings: [],
  };
  emitSession(info);
  return id;
}

export async function reopenSession(sessionId: string): Promise<void> {
  const cur = sessions.find((s) => s.session_id === sessionId);
  if (cur) emitSession({ ...cur, status: "idle" });
}

export async function closeSession(sessionId: string): Promise<void> {
  emitSession({ session_id: sessionId, title: "", status: "closed", warnings: [] });
}

export async function sendMessage(sessionId: string, text: string): Promise<void> {
  calls.sent.push({ sessionId, text });
}

export async function steerSession(sessionId: string, text: string): Promise<void> {
  calls.sent.push({ sessionId, text });
}

export async function followUpSession(sessionId: string, text: string): Promise<void> {
  calls.sent.push({ sessionId, text });
}

export async function interruptSession(): Promise<void> {}
export async function runBash() {
  return { output: "", exitCode: 0, cancelled: false, truncated: false };
}

export async function listMessages(sessionId: string): Promise<ChatMessage[]> {
  return [...(messagesBySession.get(sessionId) ?? [])];
}

export async function listAvailableModels(): Promise<ModelOption[]> {
  return [
    {
      provider: "anthropic",
      id: "claude-sonnet-4",
      name: "Claude Sonnet 4",
      reasoning: true,
      context_window: 200000,
    },
    {
      provider: "openai",
      id: "gpt-5",
      name: "GPT-5",
      reasoning: true,
      context_window: 256000,
    },
  ];
}

export async function changeModel(
  sessionId: string,
  provider: string,
  modelId: string,
  thinkingLevel: string,
): Promise<void> {
  calls.models.push({ sessionId, provider, modelId, thinkingLevel });
  const cur = sessions.find((s) => s.session_id === sessionId);
  if (cur) {
    emitSession({
      ...cur,
      provider,
      model_id: modelId,
      model_name: modelId,
      thinking_level: thinkingLevel,
    });
  }
}

export async function changePermissionMode(sessionId: string, mode: string): Promise<void> {
  const cur = sessions.find((s) => s.session_id === sessionId);
  if (cur) emitSession({ ...cur, permission_mode: mode });
}

export async function compactSession(): Promise<void> {}
export async function clearSession(): Promise<void> {}
export async function listForkMessages(): Promise<ForkMessage[]> {
  return [];
}
export async function forkSession(): Promise<string> {
  return "";
}
export async function listCommandCatalog(): Promise<ComposerCommand[]> {
  return [];
}
export async function searchSessionFiles(): Promise<string[]> {
  return [];
}
export async function saveAttachment(_sid: string, file: File): Promise<string> {
  return `/tmp/${file.name}`;
}

export async function listPermissions(sessionId: string): Promise<PermissionRequest[]> {
  return [...(permissionsBySession.get(sessionId) ?? [])];
}

export async function resolvePermission(
  sessionId: string,
  requestId: string,
  decision: string,
  reason = "",
): Promise<void> {
  calls.resolvedPermissions.push({ sessionId, requestId, decision, reason });
  const next = (permissionsBySession.get(sessionId) ?? []).filter((p) => p.id !== requestId);
  permissionsBySession.set(sessionId, next);
  for (const cb of permListeners) cb(sessionId);
}

export async function listSurfaces(sessionId: string): Promise<Surface[]> {
  return [...(surfacesBySession.get(sessionId) ?? [])];
}

export async function runCanvasAPI(): Promise<unknown> {
  return {};
}
export async function registerCanvasAPI(): Promise<void> {}
export async function checkCanvasAPI(): Promise<void> {}
export async function deleteCanvasPage(): Promise<void> {}
export async function deleteCanvasCard(): Promise<void> {}
export async function updateSurfacePayload(
  _sessionId: string,
  surfaceId: string,
  payload: unknown,
): Promise<Surface> {
  return { id: surfaceId, kind: "whiteboard", payload, revision: 1 };
}
export async function deleteCanvasPanel(): Promise<void> {}
export async function undoCanvasDelete(): Promise<Surface[]> {
  return [];
}
export async function confirmCanvasDelete(): Promise<boolean> {
  return true;
}
export async function confirmConversationClear(): Promise<boolean> {
  return true;
}
export async function notifyDesktop(): Promise<void> {}
export async function copyCanvasRequest(): Promise<void> {}
export async function openURL(): Promise<void> {}
export async function showError(): Promise<void> {}

export async function getSettings() {
  return {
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
    providers: [],
    runtime: {
      pi_available: true,
      pi_path: "/usr/local/bin/pi",
      pi_version: "1.7.0",
      work_dir: "",
    },
  };
}
export async function updateSettings(next: unknown) {
  const cur = await getSettings();
  return { ...cur, settings: next };
}
export async function setProviderAPIKey() {
  return getSettings();
}
export async function deleteProviderAPIKey() {
  return getSettings();
}
export async function listPiModels() {
  return [];
}

export function onSessionChanged(cb: (s: SessionInfo) => void): () => void {
  sessionListeners.add(cb);
  return () => sessionListeners.delete(cb);
}
export function onPermissionsChanged(cb: (sessionId: string) => void): () => void {
  permListeners.add(cb);
  return () => permListeners.delete(cb);
}
export function onSurfaceChanged(cb: (sessionId: string, s: Surface) => void): () => void {
  surfaceListeners.add(cb);
  return () => surfaceListeners.delete(cb);
}
export function onInputClosed(cb: (sessionId: string, c: InputClose) => void): () => void {
  inputClosedListeners.add(cb);
  return () => inputClosedListeners.delete(cb);
}
export async function submitForm(
  sessionId: string,
  surfaceId: string,
  revision: number,
  values: Record<string, unknown>,
): Promise<void> {
  calls.submits.push({ sessionId, surfaceId, revision, values });
  if (rejectFormsFlag) {
    for (const cb of formRejectedListeners) cb(sessionId, surfaceId, revision);
    return;
  }
  window.__metamong.inputClosed(sessionId, surfaceId, revision, "submitted");
}
export async function cancelForm(
  sessionId: string,
  surfaceId: string,
  revision: number,
): Promise<void> {
  if (rejectFormsFlag) {
    for (const cb of formRejectedListeners) cb(sessionId, surfaceId, revision);
    return;
  }
  calls.cancels.push({ sessionId, surfaceId, revision });
  window.__metamong.inputClosed(sessionId, surfaceId, revision, "cancelled");
}
export function onFormRejected(
  cb: (sessionId: string, surfaceId: string, revision: number) => void,
): () => void {
  formRejectedListeners.add(cb);
  return () => formRejectedListeners.delete(cb);
}
export function onChatMessages(cb: (sessionId: string, b: ChatBatch) => void): () => void {
  chatListeners.add(cb);
  return () => chatListeners.delete(cb);
}
export async function listMods(): Promise<ModStatusView[]> {
  return [];
}
export async function listModOperations(): Promise<string[]> {
  return [];
}
export async function promoteCardToMod(): Promise<ModStatusView> {
  return {
    mod: {
      id: "m1",
      type: "declarative",
      title: "Mod",
      kind: "vega-lite",
      template: "{}",
      operation: "op",
      interval_seconds: 10,
      approved: false,
      enabled: false,
      created_at: "",
    },
    running: false,
    needs_approval: true,
  };
}
export async function saveCustomMod(): Promise<ModStatusView> {
  return {
    mod: {
      id: "c1",
      type: "custom",
      title: "Custom",
      kind: "custom-mod",
      code: "<div>hi</div>",
      interval_seconds: 10,
      approved: false,
      enabled: false,
      created_at: "",
    },
    running: false,
    needs_approval: true,
  };
}
export async function approveAndEnableMod(): Promise<void> {}
export async function setModEnabled(): Promise<void> {}
export async function refreshModNow(): Promise<void> {}
export async function deleteMod(): Promise<void> {}
export function onModChanged(): () => void {
  return () => {};
}
export function startWindowDrag(): void {}
export function toggleWindowZoom(): void {}
export async function upsertCanvasSurface(
  sessionId: string,
  item: Omit<Surface, "revision">,
): Promise<Surface> {
  const stored: Surface = { ...item, revision: 1 };
  window.__metamong.surface(sessionId, stored);
  return stored;
}
export async function restoreCanvasSnapshot(
  sessionId: string,
  items: Array<Omit<Surface, "revision">>,
): Promise<Surface[]> {
  return items.map((item) => {
    const stored: Surface = { ...item, revision: 1 };
    window.__metamong.surface(sessionId, stored);
    return stored;
  });
}
