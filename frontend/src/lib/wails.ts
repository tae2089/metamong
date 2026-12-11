// The only module that imports the Wails runtime and generated bindings.
// Tests and the e2e fake runtime replace this module alone, so it holds no
// logic beyond normalizing binding results (nil slices, status strings).
import { msg } from "@lit/localize";
import { Browser, Clipboard, Dialogs, Events, System } from "@wailsio/runtime";
import {
  API as CanvasAPI,
  Service as CanvasService,
  type APICall,
} from "../../bindings/github.com/tae2089/metamong/internal/canvas";
import {
  NotificationService,
  SessionService,
  type ChatMessage,
  type ComposerCommand,
  type ModelOption,
  type PermissionRequest,
  type SessionInfo as RawSessionInfo,
  type ToolCallItem,
  type UsageInfo,
} from "../../bindings/github.com/tae2089/metamong/internal/desktop";
import { Service as ModService } from "../../bindings/github.com/tae2089/metamong/internal/mod";
import { Service as SettingsService } from "../../bindings/github.com/tae2089/metamong/internal/settings";
import type { ForkMessage } from "../../bindings/github.com/tae2089/metamong/internal/pirpc";
import {
  ChatMessages,
  FormCancel,
  FormRejected,
  FormSubmit,
  InputClosed,
  ModChanged,
  PermissionChanged,
  SessionChanged,
  SurfaceChanged,
} from "../../bindings/events";

export type {
  APICall,
  ChatMessage,
  ComposerCommand,
  ForkMessage,
  ModelOption,
  PermissionRequest,
  ToolCallItem,
  UsageInfo,
};

export interface DiffLine {
  kind: "ctx" | "add" | "del";
  text: string;
}

export type ModType = "declarative" | "custom";

export interface Mod {
  id: string;
  type?: ModType;
  title: string;
  kind: SurfaceKind;
  template?: unknown;
  code?: string;
  approved_hash?: string;
  previous_code?: string;
  operation?: string;
  arguments?: Record<string, unknown> | null;
  data_path?: string;
  interval_seconds: number;
  approved: boolean;
  enabled: boolean;
  created_at: string;
}

export interface ModStatusView {
  mod: Mod;
  running: boolean;
  needs_approval: boolean;
  pending_diff?: DiffLine[] | null;
  last_updated?: string;
  last_error?: string;
}

export interface SurfaceReference {
  id: string;
  revision: number;
}

export interface Layout {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type SurfaceKind =
  | "a2ui"
  | "vega-lite"
  | "custom-mod"
  | "whiteboard"
  | "table"
  | "kpi"
  | "kanban"
  | "diff"
  | "markdown"
  | "timeline"
  | "mermaid"
  | "logs"
  | "checklist"
  | "calendar";
export type InputEnd = "submitted" | "cancelled" | "timeout";
export type InputState = "waiting" | InputEnd;

export interface Surface {
  id: string;
  kind: SurfaceKind;
  title?: string;
  payload: unknown;
  layout?: Layout;
  page?: string;
  display?: "card" | "panel";
  revision: number;
  input?: InputState;
}

export interface InputClose {
  surface_id: string;
  revision: number;
  status: InputEnd;
}

export type SessionStatus = "idle" | "working" | "blocked" | "done" | "exited" | "closed";

/** Usage shape consumed by metamong-usage-ring.ts and usage.ts. */
export interface SessionUsage {
  model?: { id: string };
  context_window?: { context_window_size: number; used_percentage?: number };
  rate_limits?: {
    five_hour?: { used_percentage: number; resets_at?: number };
    seven_day?: { used_percentage: number; resets_at?: number };
  };
}

export interface SessionInfo {
  session_id: string;
  title: string;
  status: SessionStatus;
  provider?: string;
  model_id?: string;
  model_name?: string;
  thinking_level?: string;
  permission_mode?: string;
  can_fork?: boolean;
  usage?: SessionUsage;
  raw_usage?: UsageInfo | null;
  warnings: string[];
}

export interface ChatBatch {
  replace: boolean;
  messages: ChatMessage[];
}

function toSessionUsage(modelId?: string, u?: UsageInfo | null): SessionUsage | undefined {
  if (!u || u.total_tokens <= 0) return undefined;
  const ctxSize = u.context_window ?? 0;
  const usedPct = ctxSize > 0 ? Math.min(100, (u.total_tokens / ctxSize) * 100) : undefined;
  return {
    model: modelId ? { id: modelId } : undefined,
    context_window:
      ctxSize > 0 ? { context_window_size: ctxSize, used_percentage: usedPct } : undefined,
  };
}

function toInfo(s: RawSessionInfo): SessionInfo {
  return {
    session_id: s.session_id,
    title: s.title,
    status: s.status as SessionStatus,
    provider: s.provider,
    model_id: s.model_id,
    model_name: s.model_name,
    thinking_level: s.thinking_level,
    permission_mode: s.permission_mode,
    can_fork: s.can_fork,
    usage: toSessionUsage(s.model_id, s.usage),
    raw_usage: s.usage,
    warnings: s.warnings ?? [],
  };
}

export async function listSessions(): Promise<SessionInfo[]> {
  return ((await SessionService.List()) ?? []).map(toInfo);
}

export async function newSession(provider = "", modelId = "", thinkingLevel = ""): Promise<string> {
  if (provider || modelId || thinkingLevel) {
    return SessionService.NewWithModel(provider, modelId, thinkingLevel);
  }
  return SessionService.New();
}

export async function reopenSession(sessionId: string): Promise<void> {
  await SessionService.Reopen(sessionId);
}

export async function closeSession(sessionId: string): Promise<void> {
  await SessionService.Close(sessionId);
}

export async function sendMessage(sessionId: string, text: string): Promise<void> {
  await SessionService.Send(sessionId, text);
}

export async function steerSession(sessionId: string, text: string): Promise<void> {
  await SessionService.Steer(sessionId, text);
}

export async function followUpSession(sessionId: string, text: string): Promise<void> {
  await SessionService.FollowUp(sessionId, text);
}

export async function interruptSession(sessionId: string): Promise<void> {
  await SessionService.Interrupt(sessionId);
}

export async function runBash(
  sessionId: string,
  command: string,
): Promise<{ output: string; exitCode: number; cancelled: boolean; truncated: boolean }> {
  return (await SessionService.RunBash(sessionId, command)) as unknown as {
    output: string;
    exitCode: number;
    cancelled: boolean;
    truncated: boolean;
  };
}

export async function listMessages(sessionId: string): Promise<ChatMessage[]> {
  return (await SessionService.Messages(sessionId)) ?? [];
}

export async function listAvailableModels(sessionId: string): Promise<ModelOption[]> {
  return (await SessionService.AvailableModels(sessionId)) ?? [];
}

export async function changeModel(
  sessionId: string,
  provider: string,
  modelId: string,
  thinkingLevel: string,
): Promise<void> {
  await SessionService.ChangeModel(sessionId, provider, modelId, thinkingLevel);
}

export async function changePermissionMode(sessionId: string, mode: string): Promise<void> {
  await SessionService.ChangePermissionMode(sessionId, mode);
}

export async function compactSession(sessionId: string, instructions = ""): Promise<void> {
  await SessionService.Compact(sessionId, instructions);
}

export async function clearSession(sessionId: string): Promise<void> {
  await SessionService.Clear(sessionId);
}

export async function listForkMessages(sessionId: string): Promise<ForkMessage[]> {
  return (await SessionService.ForkMessages(sessionId)) ?? [];
}

export async function forkSession(sessionId: string, entryId: string): Promise<string> {
  return SessionService.Fork(sessionId, entryId);
}

export async function listCommandCatalog(sessionId: string): Promise<ComposerCommand[]> {
  return (await SessionService.CommandCatalog(sessionId)) ?? [];
}

export async function searchSessionFiles(sessionId: string, query: string): Promise<string[]> {
  return (await SessionService.SearchFiles(sessionId, query)) ?? [];
}

export async function saveAttachment(sessionId: string, file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return SessionService.SaveAttachment(sessionId, file.name, btoa(binary));
}

export async function listPermissions(sessionId: string): Promise<PermissionRequest[]> {
  return (await SessionService.Permissions(sessionId)) ?? [];
}

export async function resolvePermission(
  sessionId: string,
  requestId: string,
  decision: string,
  reason = "",
): Promise<void> {
  await SessionService.ResolvePermission(sessionId, requestId, decision, reason);
}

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

export async function updateSurfacePayload(
  sessionId: string,
  surfaceId: string,
  payload: unknown,
): Promise<Surface> {
  const s = await SessionService.UpdateSurfacePayload(sessionId, surfaceId, payload);
  return { ...s, payload: s.payload } as Surface;
}

export interface UserSurfaceInput {
  id: string;
  kind: SurfaceKind;
  title?: string;
  page?: string;
  display?: Surface["display"];
  layout?: Layout;
  payload: unknown;
}

export async function upsertCanvasSurface(
  sessionId: string,
  item: UserSurfaceInput,
): Promise<Surface> {
  const s = await SessionService.UpsertCanvasSurface(
    sessionId,
    item as Parameters<typeof SessionService.UpsertCanvasSurface>[1],
  );
  return { ...s, payload: s.payload } as Surface;
}

export async function restoreCanvasSnapshot(
  sessionId: string,
  items: UserSurfaceInput[],
): Promise<Surface[]> {
  const payload = items.map((item) => ({
    id: item.id,
    kind: item.kind,
    title: item.title,
    page: item.page,
    display: item.display,
    layout: item.layout,
    payload: item.payload,
  })) as Parameters<typeof SessionService.RestoreCanvasSnapshot>[1];
  const list = await SessionService.RestoreCanvasSnapshot(sessionId, payload);
  return (list ?? []).map((s) => ({ ...s, payload: s.payload }) as Surface);
}

export async function deleteCanvasPanel(sessionId: string, panel: SurfaceReference): Promise<void> {
  await SessionService.DeleteCanvasPanel(sessionId, panel);
}

export async function undoCanvasDelete(sessionId: string): Promise<Surface[]> {
  return ((await SessionService.UndoCanvasDelete(sessionId)) ?? []) as Surface[];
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

export async function notifyDesktop(title: string, body: string): Promise<void> {
  await NotificationService.Notify(title, body);
}

export async function copyCanvasRequest(text: string): Promise<void> {
  await Clipboard.SetText(text);
}

export async function openURL(url: string): Promise<void> {
  await Browser.OpenURL(url);
}

export async function showError(title: string, message: string): Promise<void> {
  await Dialogs.Error({ Title: title, Message: message });
}

export function onSessionChanged(cb: (s: SessionInfo) => void): () => void {
  return Events.On(SessionChanged, (ev) => cb(toInfo(ev.data as RawSessionInfo)));
}

export function onPermissionsChanged(cb: (sessionId: string) => void): () => void {
  return Events.On(PermissionChanged, (ev) => cb(String(ev.data ?? "")));
}

export function onSurfaceChanged(cb: (sessionId: string, s: Surface) => void): () => void {
  return Events.On(SurfaceChanged, (ev) => cb(ev.data.session_id, ev.data.surface as Surface));
}

export function onInputClosed(cb: (sessionId: string, c: InputClose) => void): () => void {
  return Events.On(InputClosed, (ev) =>
    cb(ev.data.session_id, {
      surface_id: ev.data.surface_id,
      revision: ev.data.revision,
      status: ev.data.status as InputEnd,
    }),
  );
}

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

export async function cancelForm(
  sessionId: string,
  surfaceId: string,
  revision: number,
): Promise<void> {
  await Events.Emit(FormCancel, { session_id: sessionId, surface_id: surfaceId, revision });
}

export function onFormRejected(
  cb: (sessionId: string, surfaceId: string, revision: number) => void,
): () => void {
  return Events.On(FormRejected, (ev) =>
    cb(ev.data.session_id, ev.data.surface_id, ev.data.revision),
  );
}

export function onChatMessages(cb: (sessionId: string, b: ChatBatch) => void): () => void {
  return Events.On(ChatMessages, (ev) =>
    cb(ev.data.session_id, {
      replace: ev.data.replace,
      messages: (ev.data.messages ?? []) as ChatMessage[],
    }),
  );
}

export async function listMods(): Promise<ModStatusView[]> {
  return ((await ModService.List()) ?? []) as unknown as ModStatusView[];
}

export async function listModOperations(): Promise<string[]> {
  return (await ModService.Operations()) ?? [];
}

export async function promoteCardToMod(
  sessionId: string,
  surfaceId: string,
  id: string,
  title: string,
  operation: string,
  args: Record<string, unknown>,
  dataPath: string,
  intervalSeconds: number,
): Promise<ModStatusView> {
  return (await ModService.PromoteFromCard(
    sessionId,
    surfaceId,
    id,
    title,
    operation,
    args,
    dataPath,
    intervalSeconds,
  )) as unknown as ModStatusView;
}

export async function saveCustomMod(
  id: string,
  title: string,
  code: string,
  operation: string,
  args: Record<string, unknown>,
  intervalSeconds: number,
): Promise<ModStatusView> {
  return (await ModService.SaveCustomMod(
    id,
    title,
    code,
    operation,
    args,
    intervalSeconds,
  )) as unknown as ModStatusView;
}

export async function approveAndEnableMod(sessionId: string, modId: string): Promise<void> {
  await ModService.ApproveAndEnable(sessionId, modId);
}

export async function setModEnabled(
  sessionId: string,
  modId: string,
  enabled: boolean,
): Promise<void> {
  await ModService.SetEnabled(sessionId, modId, enabled);
}

export async function refreshModNow(sessionId: string, modId: string): Promise<void> {
  await ModService.RefreshNow(sessionId, modId);
}

export async function deleteMod(modId: string): Promise<void> {
  await ModService.Delete(modId);
}

export function onModChanged(cb: (mods: ModStatusView[]) => void): () => void {
  return Events.On(ModChanged, (ev) => cb((ev.data as ModStatusView[]) ?? []));
}

export interface AppSettings {
  locale: string;
  work_dir: string;
  notify_finished: boolean;
  notify_waiting: boolean;
  notify_ended: boolean;
  default_provider: string;
  default_model: string;
  default_thinking: string;
  default_permission_mode: string;
  enabled_models: string[];
}

export interface PiModelOption {
  provider: string;
  id: string;
  context: string;
  max_out: string;
  thinking: boolean;
  images: boolean;
}

export interface ProviderStatus {
  id: string;
  name: string;
  env_var: string;
  configured: boolean;
  source: "saved" | "env" | "none";
  masked_hint: string;
}

export interface RuntimeInfo {
  pi_available: boolean;
  pi_path: string;
  pi_version: string;
  work_dir: string;
}

export interface SettingsView {
  settings: AppSettings;
  providers: ProviderStatus[];
  runtime: RuntimeInfo;
}

export async function getSettings(): Promise<SettingsView> {
  return (await SettingsService.Get()) as unknown as SettingsView;
}

export async function updateSettings(next: AppSettings): Promise<SettingsView> {
  return (await SettingsService.Update(next)) as unknown as SettingsView;
}

export async function setProviderAPIKey(provider: string, key: string): Promise<SettingsView> {
  return (await SettingsService.SetAPIKey(provider, key)) as unknown as SettingsView;
}

export async function deleteProviderAPIKey(provider: string): Promise<SettingsView> {
  return (await SettingsService.DeleteAPIKey(provider)) as unknown as SettingsView;
}

export async function listPiModels(): Promise<PiModelOption[]> {
  return ((await SettingsService.ListModels()) ?? []) as unknown as PiModelOption[];
}

export function startWindowDrag(): void {
  System.invoke("wails:drag");
}

export function toggleWindowZoom(): void {
  System.invoke("wails:drag:doubleclick");
}
