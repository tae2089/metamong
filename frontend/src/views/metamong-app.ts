import { msg, str } from "@lit/localize";
import { LitElement, css, html } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { clearLayouts, readLayouts, writeLayouts } from "../lib/canvas-layout";
import { downloadExportedContent, safeFilename } from "../lib/card-export";
import { errorText, isAppClosing, isNotificationsUnavailable } from "../lib/errors";
import { setLocale } from "../lib/i18n";
import { matchesSearch } from "../lib/hangul-search";
import { buildSessionBackup, parseSessionBackup } from "../lib/session-backup";
import { readUIPrefs, setUIPrefs } from "../lib/ui-prefs";
import {
  closeIcon,
  gearIcon,
  modsIcon,
  plugIcon,
  sidebarLeftIcon,
  sidebarRightIcon,
} from "../lib/icons";
import "./metamong-api-settings";
import "./metamong-mods";
import type { PromoteModTarget } from "./metamong-mods";
import "../components/metamong-command-palette";
import type { PaletteCommand } from "../components/metamong-command-palette";
import "../components/metamong-notices";
import "../components/metamong-shortcuts-modal";
import "./metamong-session";
import "./metamong-settings";
import { setThemePreference } from "../lib/theme";
import { TooltipController, tooltipStyles } from "../components/tooltip";
import {
  addNotice,
  alertFor,
  alertText,
  alertTitle,
  noticeFor,
  readNotices,
  writeNotices,
  type Notice,
} from "../lib/notices";
import { controls } from "../lib/styles";
import {
  closeSession,
  getSettings,
  listMessages,
  listSessions,
  listSurfaces,
  newSession,
  notifyDesktop,
  onSessionChanged,
  restoreCanvasSnapshot,
  showError,
  startWindowDrag,
  toggleWindowZoom,
  type AppSettings,
  type SessionInfo,
  type SessionStatus,
  type SettingsView,
} from "../lib/wails";

function statusLabel(status: Exclude<SessionStatus, "closed">): string {
  switch (status) {
    case "idle":
      return msg("Idle");
    case "working":
      return msg("Working");
    case "blocked":
      return msg("Needs you");
    case "done":
      return msg("Done");
    case "exited":
      return msg("Ended");
  }
}

function sessionTitle(title: string): string {
  return title || msg("New session");
}

const sidebarKey = "metamong.leftSidebar";
const panelKey = "metamong.agentPanel";
const titlesKey = "metamong.sessionTitles";
const pinnedKey = "metamong.pinnedSessions";
const recentClosedKey = "metamong.recentClosedSessions";
const tagsKey = "metamong.sessionTags";

function readSessionTags(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(tagsKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(v)) {
        const list = v.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
        if (list.length > 0) out[k] = list;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeSessionTags(tags: Record<string, string[]>): void {
  try {
    localStorage.setItem(tagsKey, JSON.stringify(tags));
  } catch {
    // ignore storage errors
  }
}

interface RecentClosedSession {
  id: string;
  title: string;
  closedAt: string;
}

function readPinnedSessions(): string[] {
  try {
    const raw = localStorage.getItem(pinnedKey);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writePinnedSessions(ids: string[]): void {
  try {
    localStorage.setItem(pinnedKey, JSON.stringify(ids));
  } catch {
    // ignore storage errors
  }
}

function readRecentClosed(): RecentClosedSession[] {
  try {
    const raw = localStorage.getItem(recentClosedKey);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is RecentClosedSession =>
        typeof x === "object" &&
        x !== null &&
        typeof (x as RecentClosedSession).id === "string" &&
        typeof (x as RecentClosedSession).title === "string",
    );
  } catch {
    return [];
  }
}

function writeRecentClosed(items: RecentClosedSession[]): void {
  try {
    localStorage.setItem(recentClosedKey, JSON.stringify(items.slice(0, 10)));
  } catch {
    // ignore storage errors
  }
}

function readSessionTitles(): Record<string, string> {
  try {
    const raw = localStorage.getItem(titlesKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeSessionTitles(titles: Record<string, string>): void {
  try {
    localStorage.setItem(titlesKey, JSON.stringify(titles));
  } catch {
    // ignore storage errors
  }
}

function readSidebarOpen(): boolean {
  try {
    return localStorage.getItem(sidebarKey) !== "closed";
  } catch {
    return true;
  }
}

function readPanelOpen(): boolean {
  try {
    return localStorage.getItem(panelKey) !== "closed";
  } catch {
    return true;
  }
}

export class MetamongApp extends LitElement {
  private readonly tooltip = new TooltipController(this);

  static override properties = {
    sessions: { state: true },
    activeId: { state: true },
    starting: { state: true },
    sidebarOpen: { state: true },
    panelOpen: { state: true },
    showAPISettings: { state: true },
    showMods: { state: true },
    showSettings: { state: true },
    appSettings: { state: true },
    promoteTarget: { state: true },
    notices: { state: true },
    sessionQuery: { state: true },
    customTitles: { state: true },
    editingSessionId: { state: true },
    editingTitle: { state: true },
    pinnedIds: { state: true },
    recentClosed: { state: true },
    sessionTags: { state: true },
    activeTagFilter: { state: true },
    editingTagSessionId: { state: true },
    editingTagInput: { state: true },
    focusMode: { state: true },
    showCommandPalette: { state: true },
    paletteCommands: { state: true },
    showShortcuts: { state: true },
  };

  declare private sessions: SessionInfo[];
  declare private activeId: string;
  declare private starting: boolean;
  declare private sidebarOpen: boolean;
  declare private panelOpen: boolean;
  declare private showAPISettings: boolean;
  declare private showMods: boolean;
  declare private showSettings: boolean;
  declare private appSettings?: AppSettings;
  declare private promoteTarget?: PromoteModTarget;
  declare private notices: Notice[];
  declare private sessionQuery: string;
  declare private customTitles: Record<string, string>;
  declare private editingSessionId: string;
  declare private editingTitle: string;
  declare private pinnedIds: string[];
  declare private recentClosed: RecentClosedSession[];
  declare private sessionTags: Record<string, string[]>;
  declare private activeTagFilter: string;
  declare private editingTagSessionId: string;
  declare private editingTagInput: string;
  declare private focusMode: boolean;
  declare private showCommandPalette: boolean;
  declare private paletteCommands: PaletteCommand[];
  declare private showShortcuts: boolean;
  private offSession?: () => void;

  constructor() {
    super();
    this.sessions = [];
    this.activeId = "";
    this.starting = false;
    this.sidebarOpen = readSidebarOpen();
    this.panelOpen = readPanelOpen();
    this.showAPISettings = false;
    this.showMods = false;
    this.showSettings = false;
    this.notices = readNotices();
    this.sessionQuery = "";
    this.customTitles = readSessionTitles();
    this.editingSessionId = "";
    this.editingTitle = "";
    this.pinnedIds = readPinnedSessions();
    this.recentClosed = readRecentClosed();
    this.sessionTags = readSessionTags();
    this.activeTagFilter = "";
    this.editingTagSessionId = "";
    this.editingTagInput = "";
    this.focusMode = false;
    this.showCommandPalette = false;
    this.paletteCommands = [];
    this.showShortcuts = false;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.offSession = onSessionChanged((next) => this.applySessionChange(next));
    window.addEventListener("keydown", this.handleGlobalKeyDown);
    void this.loadSessions();
    void this.loadSettings();
  }

  override disconnectedCallback(): void {
    window.removeEventListener("keydown", this.handleGlobalKeyDown);
    this.offSession?.();
    super.disconnectedCallback();
  }

  private handleGlobalKeyDown = (e: KeyboardEvent): void => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (this.showCommandPalette) {
        this.showCommandPalette = false;
      } else {
        this.openCommandPalette();
      }
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && e.key === "/") {
      e.preventDefault();
      this.showShortcuts = !this.showShortcuts;
      if (this.showShortcuts) {
        this.showCommandPalette = false;
      }
      return;
    }
    if (mod && !e.altKey && e.shiftKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      this.focusMode = !this.focusMode;
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && e.key === ",") {
      e.preventDefault();
      this.showSettings = !this.showSettings;
      if (this.showSettings) {
        this.showMods = false;
        this.showAPISettings = false;
      }
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "n") {
      e.preventDefault();
      void this.handleNewSession();
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "b") {
      e.preventDefault();
      this.toggleSidebar();
      return;
    }
    if (mod && !e.altKey && e.shiftKey && e.key.toLowerCase() === "b") {
      e.preventDefault();
      this.togglePanel();
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && (e.key === "=" || e.key === "+")) {
      e.preventDefault();
      const cur = readUIPrefs();
      setUIPrefs({ fontScale: cur.fontScale + 0.05 });
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && e.key === "-") {
      e.preventDefault();
      const cur = readUIPrefs();
      setUIPrefs({ fontScale: cur.fontScale - 0.05 });
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && e.key === "0") {
      e.preventDefault();
      setUIPrefs({ fontScale: 1 });
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "l") {
      e.preventDefault();
      if (!this.panelOpen) this.togglePanel();
      void this.updateComplete.then(() => {
        const sess = this.renderRoot.querySelector("metamong-session") as
          (HTMLElement & { focusChat?: () => void }) | null;
        sess?.focusChat?.();
      });
      return;
    }
    if (
      e.key === "Escape" &&
      (this.showSettings ||
        this.showMods ||
        this.showAPISettings ||
        this.showCommandPalette ||
        this.showShortcuts ||
        this.focusMode)
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (this.showCommandPalette) {
        this.showCommandPalette = false;
        return;
      }
      if (this.showShortcuts) {
        this.showShortcuts = false;
        return;
      }
      if (this.showSettings || this.showMods || this.showAPISettings) {
        this.showSettings = false;
        this.showMods = false;
        this.showAPISettings = false;
        this.promoteTarget = undefined;
        return;
      }
      if (this.focusMode) {
        this.focusMode = false;
      }
    }
  };

  private async loadSettings(): Promise<void> {
    try {
      const view = await getSettings();
      this.appSettings = view.settings;
      if (view.settings.locale === "ko" || view.settings.locale === "en") {
        await setLocale(view.settings.locale);
      }
    } catch {
      // ignore non-critical settings bootstrap errors
    }
  }

  private async loadSessions(): Promise<void> {
    try {
      const list = await listSessions();
      this.sessions = list;
      if (!this.activeId && list.length > 0) {
        this.activeId = list[0].session_id;
      }
    } catch (err) {
      if (!isAppClosing(err)) {
        await showError(msg("Could not load sessions"), errorText(err));
      }
    }
  }

  private applySessionChange(next: SessionInfo): void {
    const prev = this.sessions.find((s) => s.session_id === next.session_id);
    if (next.status === "closed") {
      clearLayouts(next.session_id);
      try {
        localStorage.removeItem(`metamong.canvasPrefs.${next.session_id}`);
        localStorage.removeItem(`metamong.chatDraft.${next.session_id}`);
      } catch {
        // ignore storage errors
      }
      this.sessions = this.sessions.filter((s) => s.session_id !== next.session_id);
      if (this.activeId === next.session_id) {
        this.activeId = this.sessions[0]?.session_id ?? "";
      }
      return;
    }

    const idx = this.sessions.findIndex((s) => s.session_id === next.session_id);
    if (idx >= 0) {
      const updated = [...this.sessions];
      updated[idx] = next;
      this.sessions = updated;
    } else {
      this.sessions = [...this.sessions, next];
      if (!this.activeId) {
        this.activeId = next.session_id;
      }
    }

    const notice = noticeFor(prev, next);
    if (notice) {
      this.notices = addNotice(this.notices, notice);
      writeNotices(this.notices);
    }

    if (document.hidden) {
      const kind = alertFor(prev, next);
      if (kind && this.shouldNotify(kind)) {
        void notifyDesktop(alertTitle(next.title), alertText(kind)).catch((err) => {
          if (!isNotificationsUnavailable(err)) {
            // ignore non-critical notification failures
          }
        });
      }
    }
  }

  private shouldNotify(kind: "finished" | "waiting" | "ended"): boolean {
    if (!this.appSettings) return true;
    switch (kind) {
      case "finished":
        return this.appSettings.notify_finished;
      case "waiting":
        return this.appSettings.notify_waiting;
      case "ended":
        return this.appSettings.notify_ended;
    }
  }

  private async handleNewSession(): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    try {
      const id = await newSession();
      this.activeId = id;
    } catch (err) {
      if (!isAppClosing(err)) {
        await showError(msg("Could not start session"), errorText(err));
      }
    } finally {
      this.starting = false;
    }
  }

  private displayTitle(s: SessionInfo): string {
    return this.customTitles[s.session_id] || sessionTitle(s.title);
  }

  private startRename(s: SessionInfo): void {
    this.editingSessionId = s.session_id;
    this.editingTitle = this.displayTitle(s);
    void this.updateComplete.then(() => {
      const input = this.renderRoot.querySelector(".s-rename-input") as HTMLInputElement | null;
      input?.focus();
      input?.select();
    });
  }

  private commitRename(sessionId: string): void {
    if (this.editingSessionId !== sessionId) return;
    const trimmed = this.editingTitle.trim();
    const next = trimmed
      ? { ...this.customTitles, [sessionId]: trimmed }
      : Object.fromEntries(Object.entries(this.customTitles).filter(([k]) => k !== sessionId));
    this.customTitles = next;
    writeSessionTitles(next);
    this.editingSessionId = "";
    this.editingTitle = "";
  }

  private cancelRename(): void {
    this.editingSessionId = "";
    this.editingTitle = "";
  }

  private async handleClose(sessionId: string): Promise<void> {
    const closing = this.sessions.find((s) => s.session_id === sessionId);
    const title = closing ? this.displayTitle(closing) : "";
    try {
      await closeSession(sessionId);
      if (title) {
        const entry: RecentClosedSession = {
          id: `${sessionId}_${Date.now()}`,
          title,
          closedAt: new Date().toISOString(),
        };
        this.recentClosed = [entry, ...this.recentClosed.filter((r) => r.title !== title)].slice(
          0,
          10,
        );
        writeRecentClosed(this.recentClosed);
      }
      if (this.pinnedIds.includes(sessionId)) {
        this.pinnedIds = this.pinnedIds.filter((id) => id !== sessionId);
        writePinnedSessions(this.pinnedIds);
      }
      if (sessionId in this.customTitles) {
        const next = Object.fromEntries(
          Object.entries(this.customTitles).filter(([k]) => k !== sessionId),
        );
        this.customTitles = next;
        writeSessionTitles(next);
      }
    } catch (err) {
      if (!isAppClosing(err)) {
        await showError(msg("Could not close session"), errorText(err));
      }
    }
  }

  private togglePinSession(sessionId: string): void {
    if (this.pinnedIds.includes(sessionId)) {
      this.pinnedIds = this.pinnedIds.filter((id) => id !== sessionId);
    } else {
      this.pinnedIds = [sessionId, ...this.pinnedIds];
    }
    writePinnedSessions(this.pinnedIds);
  }

  private async restoreClosedSession(item: RecentClosedSession): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    try {
      const id = await newSession();
      this.activeId = id;
      const nextTitles = { ...this.customTitles, [id]: item.title };
      this.customTitles = nextTitles;
      writeSessionTitles(nextTitles);
      this.recentClosed = this.recentClosed.filter((r) => r.id !== item.id);
      writeRecentClosed(this.recentClosed);
    } catch (err) {
      if (!isAppClosing(err)) {
        await showError(msg("Could not start session"), errorText(err));
      }
    } finally {
      this.starting = false;
    }
  }

  private allSessionTags(): string[] {
    const set = new Set<string>();
    for (const s of this.sessions) {
      for (const t of this.sessionTags[s.session_id] ?? []) set.add(t);
    }
    return [...set].sort();
  }

  private startEditTags(s: SessionInfo): void {
    this.editingTagSessionId = s.session_id;
    this.editingTagInput = (this.sessionTags[s.session_id] ?? []).join(", ");
  }

  private openCommandPalette(): void {
    this.paletteCommands = this.buildPaletteCommands();
    this.showCommandPalette = true;
    this.showShortcuts = false;
  }

  private commitEditTags(sessionId: string): void {
    if (this.editingTagSessionId !== sessionId) return;
    const tags = [
      ...new Set(
        this.editingTagInput
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean)
          .slice(0, 6),
      ),
    ];
    const next = { ...this.sessionTags };
    if (tags.length > 0) next[sessionId] = tags;
    else Reflect.deleteProperty(next, sessionId);
    this.sessionTags = next;
    writeSessionTags(next);
    this.editingTagSessionId = "";
    this.editingTagInput = "";
  }

  private async exportActiveSessionBackup(): Promise<void> {
    const session = this.sessions.find((s) => s.session_id === this.activeId);
    if (!session) return;
    try {
      const [surfaces, messages] = await Promise.all([
        listSurfaces(session.session_id),
        listMessages(session.session_id),
      ]);
      const backup = buildSessionBackup({
        title: this.displayTitle(session),
        tags: this.sessionTags[session.session_id] ?? [],
        surfaces,
        layouts: readLayouts(session.session_id),
        messages,
      });
      downloadExportedContent({
        text: JSON.stringify(backup, null, 2),
        ext: "metamong.json",
        mime: "application/json;charset=utf-8",
        filename: safeFilename(backup.title, "session", "metamong.json"),
      });
    } catch (err) {
      await showError(msg("Could not export session"), errorText(err));
    }
  }

  private triggerImportBackup(): void {
    const input = this.renderRoot.querySelector<HTMLInputElement>("#session-backup-input");
    if (input) {
      input.value = "";
      input.click();
    }
  }

  private async handleImportBackupFile(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const maxBackupBytes = 16 * 1024 * 1024;
    if (file.size > maxBackupBytes) {
      await showError(msg("Could not import session"), msg("Backup file exceeds 16 MiB limit."));
      return;
    }
    try {
      const text = await file.text();
      const backup = parseSessionBackup(text);
      if (!backup) {
        await showError(msg("Could not import session"), msg("Invalid session backup file."));
        return;
      }
      const createdId = await newSession();
      if (backup.title) {
        const titles = { ...this.customTitles, [createdId]: backup.title };
        this.customTitles = titles;
        writeSessionTitles(titles);
      }
      if (backup.tags.length > 0) {
        const nextTags = { ...this.sessionTags, [createdId]: backup.tags };
        this.sessionTags = nextTags;
        writeSessionTags(nextTags);
      }
      if (Object.keys(backup.layouts).length > 0) {
        writeLayouts(createdId, backup.layouts);
      }
      this.activeId = createdId;
      await this.updateComplete;
      const targetSession = Array.from(this.renderRoot.querySelectorAll("metamong-session")).find(
        (el) => (el as HTMLElement & { sessionId?: string }).sessionId === createdId,
      ) as (HTMLElement & { reloadCanvasLayouts?: () => void }) | undefined;
      targetSession?.reloadCanvasLayouts?.();
      if (backup.surfaces.length > 0) {
        await restoreCanvasSnapshot(createdId, backup.surfaces);
        targetSession?.reloadCanvasLayouts?.();
      }
    } catch (err) {
      await showError(msg("Could not import session"), errorText(err));
    }
  }

  private sortedFilteredSessions(): SessionInfo[] {
    const q = this.sessionQuery.trim();
    const tag = this.activeTagFilter;
    const list = this.sessions.filter((s) => {
      if (tag && !(this.sessionTags[s.session_id] ?? []).includes(tag)) return false;
      if (!q) return true;
      const tags = (this.sessionTags[s.session_id] ?? []).join(" ");
      return matchesSearch(this.displayTitle(s), q) || matchesSearch(tags, q);
    });
    const pinSet = new Set(this.pinnedIds);
    return [...list].sort((a, b) => {
      const pa = pinSet.has(a.session_id) ? 0 : 1;
      const pb = pinSet.has(b.session_id) ? 0 : 1;
      return pa - pb;
    });
  }

  private buildPaletteCommands(): PaletteCommand[] {
    const cmds: PaletteCommand[] = [
      {
        id: "new-session",
        label: msg("New session"),
        category: msg("Session"),
        shortcut: "⌘N",
        run: () => void this.handleNewSession(),
      },
      {
        id: "toggle-focus",
        label: this.focusMode ? msg("Exit dashboard focus mode") : msg("Dashboard focus mode"),
        category: msg("View"),
        shortcut: "⌘⇧F",
        run: () => {
          this.focusMode = !this.focusMode;
        },
      },
      {
        id: "toggle-sidebar",
        label: this.sidebarOpen ? msg("Hide sessions sidebar") : msg("Show sessions sidebar"),
        category: msg("View"),
        shortcut: "⌘B",
        run: () => this.toggleSidebar(),
      },
      {
        id: "toggle-panel",
        label: this.panelOpen ? msg("Hide chat panel") : msg("Show chat panel"),
        category: msg("View"),
        shortcut: "⌘⇧B",
        run: () => this.togglePanel(),
      },
      {
        id: "toggle-canvas-lock",
        label: msg("Toggle canvas layout lock"),
        category: msg("Canvas"),
        run: () => {
          const active = Array.from(this.renderRoot.querySelectorAll("metamong-session")).find(
            (el) => !el.hasAttribute("hidden"),
          ) as (HTMLElement & { toggleCanvasLock?: () => void }) | undefined;
          active?.toggleCanvasLock?.();
        },
      },
      {
        id: "theme-light",
        label: msg("Switch to light theme"),
        category: msg("Appearance"),
        run: () => setThemePreference("light"),
      },
      {
        id: "theme-dark",
        label: msg("Switch to dark theme"),
        category: msg("Appearance"),
        run: () => setThemePreference("dark"),
      },
      {
        id: "theme-system",
        label: msg("Use system theme"),
        category: msg("Appearance"),
        run: () => setThemePreference("system"),
      },
      {
        id: "toggle-density",
        label: msg("Toggle compact / comfortable density"),
        category: msg("Appearance"),
        run: () => {
          const cur = readUIPrefs();
          setUIPrefs({ density: cur.density === "compact" ? "comfortable" : "compact" });
        },
      },
      {
        id: "export-session",
        label: msg("Export session backup"),
        category: msg("Session"),
        run: () => void this.exportActiveSessionBackup(),
      },
      {
        id: "import-session",
        label: msg("Import session backup"),
        category: msg("Session"),
        run: () => this.triggerImportBackup(),
      },
      {
        id: "open-mods",
        label: msg("Open Mods"),
        category: msg("Tools"),
        run: () => {
          this.promoteTarget = undefined;
          this.showMods = true;
        },
      },
      {
        id: "open-api",
        label: msg("Open Canvas API settings"),
        category: msg("Tools"),
        run: () => {
          this.showAPISettings = true;
        },
      },
      {
        id: "open-settings",
        label: msg("Open Settings"),
        category: msg("Tools"),
        shortcut: "⌘,",
        run: () => {
          this.showSettings = true;
        },
      },
      {
        id: "open-shortcuts",
        label: msg("Keyboard shortcuts"),
        category: msg("Help"),
        shortcut: "⌘/",
        run: () => {
          this.showShortcuts = true;
        },
      },
    ];
    for (const s of this.sessions) {
      cmds.push({
        id: `session:${s.session_id}`,
        label: this.displayTitle(s),
        category: msg("Switch session"),
        run: () => {
          this.activeId = s.session_id;
        },
      });
    }
    const activeSessionEl = Array.from(this.renderRoot.querySelectorAll("metamong-session")).find(
      (el) => !el.hasAttribute("hidden"),
    ) as
      | (HTMLElement & {
          listCanvasCards?: () => Array<{
            id: string;
            title: string;
            kind: string;
            page: string;
          }>;
          jumpToCanvasCard?: (id: string) => void;
        })
      | undefined;
    for (const card of activeSessionEl?.listCanvasCards?.() ?? []) {
      cmds.push({
        id: `card:${card.id}`,
        label: `${card.title} (${card.page})`,
        category: msg("Card"),
        run: () => {
          activeSessionEl?.jumpToCanvasCard?.(card.id);
        },
      });
    }
    return cmds;
  }

  private toggleSidebar(): void {
    this.sidebarOpen = !this.sidebarOpen;
    try {
      localStorage.setItem(sidebarKey, this.sidebarOpen ? "open" : "closed");
    } catch {
      // ignore storage errors
    }
  }

  private togglePanel(): void {
    this.panelOpen = !this.panelOpen;
    try {
      localStorage.setItem(panelKey, this.panelOpen ? "open" : "closed");
    } catch {
      // ignore storage errors
    }
  }

  override render() {
    const showSidebar = this.sidebarOpen && !this.focusMode;
    const showPanel = this.panelOpen && !this.focusMode;
    const pinSet = new Set(this.pinnedIds);
    return html`
      <div class="shell ${this.focusMode ? "focus-mode" : ""}">
        ${
          this.focusMode
            ? html`<button
                type="button"
                class="exit-focus-btn"
                @click=${() => {
                  this.focusMode = false;
                }}
              >
                ${msg("Exit focus mode")} (Esc)
              </button>`
            : html`<header
                class="titlebar"
                @mousedown=${(e: MouseEvent) => {
                  if ((e.target as HTMLElement).closest("button, metamong-notices")) return;
                  startWindowDrag();
                }}
                @dblclick=${(e: MouseEvent) => {
                  if ((e.target as HTMLElement).closest("button, metamong-notices")) return;
                  toggleWindowZoom();
                }}
              >
                <div class="titlebar-left">
                  <button
                    class="tb-icon-btn sidebar-toggle-left ${this.sidebarOpen ? "active" : ""}"
                    type="button"
                    aria-label=${this.sidebarOpen ? msg("Hide sessions sidebar") : msg("Show sessions sidebar")}
                    aria-pressed=${this.sidebarOpen ? "true" : "false"}
                    data-tooltip=${this.sidebarOpen ? msg("Hide sessions sidebar") : msg("Show sessions sidebar")}
                    @click=${this.toggleSidebar}
                  >
                    ${sidebarLeftIcon(15)}
                  </button>
                  <img class="brand-logo" src="/logo.png" alt="" width="18" height="18" />
                  <span class="brand">Metamong</span>
                </div>
                <div class="titlebar-right">
                  <button
                    class="tb-icon-btn cmd-palette-btn"
                    type="button"
                    aria-label=${msg("Command palette")}
                    data-tooltip=${msg("Command palette (⌘K)")}
                    @click=${() => {
                      this.openCommandPalette();
                    }}
                  >
                    ⌘K
                  </button>
                  <button
                    class="tb-icon-btn focus-mode-btn ${this.focusMode ? "active" : ""}"
                    type="button"
                    aria-label=${msg("Dashboard focus mode")}
                    data-tooltip=${msg("Dashboard focus mode (⌘⇧F)")}
                    @click=${() => {
                      this.focusMode = !this.focusMode;
                    }}
                  >
                    ⤢
                  </button>
                  <button
                    class="tb-icon-btn ${this.showMods ? "active" : ""}"
                    type="button"
                    aria-label=${msg("Mods")}
                    aria-pressed=${this.showMods ? "true" : "false"}
                    data-tooltip=${msg("Manage custom canvas mods")}
                    @click=${() => {
                      this.promoteTarget = undefined;
                      this.showMods = !this.showMods;
                    }}
                  >
                    ${modsIcon(15)}
                  </button>
                  <button
                    class="tb-icon-btn ${this.showAPISettings ? "active" : ""}"
                    type="button"
                    aria-label=${msg("Canvas API")}
                    aria-pressed=${this.showAPISettings ? "true" : "false"}
                    data-tooltip=${msg("Canvas API settings")}
                    @click=${() => {
                      this.showAPISettings = !this.showAPISettings;
                    }}
                  >
                    ${plugIcon(15)}
                  </button>
                  <button
                    class="tb-icon-btn ${this.showSettings ? "active" : ""}"
                    type="button"
                    aria-label=${msg("Settings")}
                    aria-pressed=${this.showSettings ? "true" : "false"}
                    data-tooltip=${msg("Settings (⌘,)")}
                    @click=${() => {
                      this.showSettings = !this.showSettings;
                    }}
                  >
                    ${gearIcon(15)}
                  </button>
                  <metamong-notices
                    .notices=${this.notices}
                    .sessionIds=${this.sessions.map((s) => s.session_id)}
                    @notice-confirm=${(e: CustomEvent<string>) => {
                      this.notices = this.notices.filter((n) => n.id !== e.detail);
                      writeNotices(this.notices);
                    }}
                    @notice-confirm-all=${() => {
                      this.notices = [];
                      writeNotices([]);
                    }}
                    @notice-open=${(e: CustomEvent<string>) => {
                      this.activeId = e.detail;
                    }}
                  ></metamong-notices>
                  <span class="tb-divider" aria-hidden="true"></span>
                  <button
                    class="tb-icon-btn sidebar-toggle-right ${this.panelOpen ? "active" : ""}"
                    type="button"
                    aria-label=${this.panelOpen ? msg("Hide chat") : msg("Show chat")}
                    aria-pressed=${this.panelOpen ? "true" : "false"}
                    data-tooltip=${this.panelOpen ? msg("Hide chat panel") : msg("Show chat panel")}
                    @click=${this.togglePanel}
                  >
                    ${sidebarRightIcon(15)}
                  </button>
                </div>
              </header>`
        }

        <div class="body ${showSidebar ? "" : "sidebar-closed"}">
          ${
            showSidebar
              ? html`
                  <aside class="sidebar" aria-label=${msg("Sessions")}>
                    <div class="sidebar-header">
                      <button
                        class="new-btn"
                        type="button"
                        ?disabled=${this.starting}
                        @click=${() => void this.handleNewSession()}
                      >
                        + ${msg("New session")}
                      </button>
                    </div>
                    ${
                      this.sessions.length > 0
                        ? html`<div class="session-search-wrap">
                            <input
                              class="session-search"
                              type="search"
                              .value=${this.sessionQuery}
                              placeholder=${msg("Filter sessions…")}
                              aria-label=${msg("Filter sessions")}
                              @input=${(e: Event) => {
                                this.sessionQuery = (e.target as HTMLInputElement).value;
                              }}
                            />
                            ${
                              this.allSessionTags().length > 0
                                ? html`<div
                                    class="tag-filter-row"
                                    role="group"
                                    aria-label=${msg("Filter by tag")}
                                  >
                                    <button
                                      type="button"
                                      class="tag-chip ${this.activeTagFilter === "" ? "active" : ""}"
                                      @click=${() => {
                                        this.activeTagFilter = "";
                                      }}
                                    >
                                      ${msg("All")}
                                    </button>
                                    ${this.allSessionTags().map(
                                      (tag) =>
                                        html`<button
                                          type="button"
                                          class="tag-chip ${this.activeTagFilter === tag ? "active" : ""}"
                                          @click=${() => {
                                            this.activeTagFilter =
                                              this.activeTagFilter === tag ? "" : tag;
                                          }}
                                        >
                                          #${tag}
                                        </button>`,
                                    )}
                                  </div>`
                                : ""
                            }
                          </div>`
                        : ""
                    }

                    <div class="session-list" role="tablist">
                      ${repeat(
                        this.sortedFilteredSessions(),
                        (s) => s.session_id,
                        (s) => {
                          const pinned = pinSet.has(s.session_id);
                          return html`
                            <div
                              class="session-item ${s.session_id === this.activeId ? "active" : ""} ${pinned ? "pinned" : ""}"
                              role="tab"
                              aria-selected=${s.session_id === this.activeId ? "true" : "false"}
                              @click=${() => {
                                this.activeId = s.session_id;
                              }}
                            >
                              <span
                                class="dot dot-${s.status}"
                                title=${statusLabel(s.status as Exclude<SessionStatus, "closed">)}
                              ></span>
                              ${
                                this.editingSessionId === s.session_id
                                  ? html`<input
                                      class="s-rename-input"
                                      type="text"
                                      .value=${this.editingTitle}
                                      aria-label=${msg("Rename session")}
                                      @click=${(e: Event) => e.stopPropagation()}
                                      @input=${(e: Event) => {
                                        this.editingTitle = (e.target as HTMLInputElement).value;
                                      }}
                                      @keydown=${(e: KeyboardEvent) => {
                                        if (e.key === "Enter") {
                                          e.preventDefault();
                                          this.commitRename(s.session_id);
                                        } else if (e.key === "Escape") {
                                          e.preventDefault();
                                          this.cancelRename();
                                        }
                                      }}
                                      @blur=${() => this.commitRename(s.session_id)}
                                    />`
                                  : html`<span
                                      class="s-title-wrap"
                                      @dblclick=${(e: Event) => {
                                        e.stopPropagation();
                                        this.startRename(s);
                                      }}
                                    >
                                      <span class="s-title">${this.displayTitle(s)}</span>
                                      ${
                                        (this.sessionTags[s.session_id] ?? []).length > 0
                                          ? html`<span class="s-tags">
                                              ${(this.sessionTags[s.session_id] ?? []).map(
                                                (tag) => html`<span class="s-tag">#${tag}</span>`,
                                              )}
                                            </span>`
                                          : ""
                                      }
                                    </span>`
                              }
                              ${
                                this.editingTagSessionId === s.session_id
                                  ? html`<input
                                      class="s-tag-input"
                                      type="text"
                                      .value=${this.editingTagInput}
                                      placeholder=${msg("tag1, tag2")}
                                      aria-label=${msg("Edit session tags")}
                                      @click=${(e: Event) => e.stopPropagation()}
                                      @input=${(e: Event) => {
                                        this.editingTagInput = (e.target as HTMLInputElement).value;
                                      }}
                                      @keydown=${(e: KeyboardEvent) => {
                                        if (e.key === "Enter") {
                                          e.preventDefault();
                                          this.commitEditTags(s.session_id);
                                        } else if (e.key === "Escape") {
                                          e.preventDefault();
                                          this.editingTagSessionId = "";
                                        }
                                      }}
                                      @blur=${() => this.commitEditTags(s.session_id)}
                                    />`
                                  : ""
                              }
                              <button
                                class="row-btn tag-btn"
                                type="button"
                                aria-label=${msg("Edit session tags")}
                                data-tooltip=${msg("Add or edit tags")}
                                @click=${(e: Event) => {
                                  e.stopPropagation();
                                  this.startEditTags(s);
                                }}
                              >
                                #
                              </button>
                              <button
                                class="row-btn pin-btn ${pinned ? "pinned" : ""}"
                                type="button"
                                aria-pressed=${pinned ? "true" : "false"}
                                aria-label=${pinned ? msg("Unpin session") : msg("Pin session")}
                                data-tooltip=${pinned ? msg("Unpin session") : msg("Pin session")}
                                @click=${(e: Event) => {
                                  e.stopPropagation();
                                  this.togglePinSession(s.session_id);
                                }}
                              >
                                📌
                              </button>
                              <button
                                class="row-btn"
                                data-tooltip=${msg("Close session")}
                                aria-label=${msg(str`Close ${this.displayTitle(s)}`)}
                                @click=${(e: Event) => {
                                  e.stopPropagation();
                                  void this.handleClose(s.session_id);
                                }}
                              >
                                ${closeIcon(14)}
                              </button>
                            </div>
                          `;
                        },
                      )}
                    </div>
                    ${
                      this.recentClosed.length > 0
                        ? html`
                            <div class="recent-closed">
                              <div class="recent-closed-head">${msg("Recently closed")}</div>
                              ${this.recentClosed.slice(0, 5).map(
                                (item) => html`
                                  <button
                                    type="button"
                                    class="recent-closed-item"
                                    @click=${() => void this.restoreClosedSession(item)}
                                  >
                                    <span class="recent-closed-title">${item.title}</span>
                                    <span class="recent-closed-restore">${msg("Reopen")}</span>
                                  </button>
                                `,
                              )}
                            </div>
                          `
                        : ""
                    }
                  </aside>
                `
              : ""
          }

          <main class="main">
            ${
              this.sessions.length > 0
                ? repeat(
                    this.sessions,
                    (s) => s.session_id,
                    (s) => html`
                      <metamong-session
                        class="session-view"
                        ?hidden=${s.session_id !== this.activeId}
                        .sessionId=${s.session_id}
                        .session=${s}
                        .status=${s.status}
                        .panelOpen=${showPanel}
                        .enabledModels=${this.appSettings?.enabled_models ?? []}
                        @open-chat-panel=${() => {
                          if (!this.panelOpen) this.togglePanel();
                          if (this.focusMode) this.focusMode = false;
                        }}
                        @promote-mod=${(e: CustomEvent<PromoteModTarget>) => {
                          this.promoteTarget = e.detail;
                          this.showMods = true;
                        }}
                      ></metamong-session>
                    `,
                  )
                : html`
                    <div class="welcome">
                      <img
                        class="welcome-logo"
                        src="/logo.png"
                        alt="Metamong"
                        width="64"
                        height="64"
                      />
                      <h1>Metamong</h1>
                      <p>
                        ${msg("Start a Pi session to chat and render live A2UI & Vega-Lite canvases.")}
                      </p>
                      <button
                        class="start-btn"
                        ?disabled=${this.starting}
                        @click=${() => void this.handleNewSession()}
                      >
                        ${msg("New session")}
                      </button>
                    </div>
                  `
            }
          </main>
        </div>

        ${
          this.showMods
            ? html`
                <div
                  class="modal-backdrop"
                  @click=${() => {
                    this.showMods = false;
                    this.promoteTarget = undefined;
                  }}
                >
                  <div class="modal-card" @click=${(e: Event) => e.stopPropagation()}>
                    <metamong-mods
                      .sessionId=${this.activeId}
                      .promoteTarget=${this.promoteTarget}
                      @close=${() => {
                        this.showMods = false;
                        this.promoteTarget = undefined;
                      }}
                    ></metamong-mods>
                  </div>
                </div>
              `
            : ""
        }
        ${
          this.showAPISettings
            ? html`
                <div class="modal-backdrop" @click=${() => (this.showAPISettings = false)}>
                  <div class="modal-card" @click=${(e: Event) => e.stopPropagation()}>
                    <metamong-api-settings
                      @close=${() => (this.showAPISettings = false)}
                    ></metamong-api-settings>
                  </div>
                </div>
              `
            : ""
        }
        ${
          this.showSettings
            ? html`
                <div class="modal-backdrop" @click=${() => (this.showSettings = false)}>
                  <div
                    class="modal-card modal-card-wide"
                    @click=${(e: Event) => e.stopPropagation()}
                  >
                    <metamong-settings
                      @settings-updated=${(e: CustomEvent<SettingsView>) => {
                        this.appSettings = e.detail.settings;
                      }}
                      @close=${() => (this.showSettings = false)}
                    ></metamong-settings>
                  </div>
                </div>
              `
            : ""
        }
        ${
          this.showCommandPalette
            ? html`<metamong-command-palette
                .commands=${this.paletteCommands}
                @close=${() => {
                  this.showCommandPalette = false;
                }}
              ></metamong-command-palette>`
            : ""
        }
        ${
          this.showShortcuts
            ? html`<metamong-shortcuts-modal
                @close=${() => {
                  this.showShortcuts = false;
                }}
              ></metamong-shortcuts-modal>`
            : ""
        }
        <input
          id="session-backup-input"
          type="file"
          accept=".json,.metamong.json"
          hidden
          @change=${(e: Event) => void this.handleImportBackupFile(e)}
        />
        ${this.tooltip.render()}
      </div>
    `;
  }

  static override styles = [
    controls,
    tooltipStyles,
    css`
      :host {
        display: block;
        height: 100vh;
        width: 100vw;
        color: var(--mm-text);
        background: var(--mm-bg);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      .exit-focus-btn {
        position: fixed;
        top: 10px;
        right: 14px;
        z-index: 40;
        padding: 5px 10px;
        border-radius: 6px;
        border: 1px solid var(--mm-border-strong);
        background: var(--mm-surface);
        color: var(--mm-text);
        font-size: 12px;
        cursor: pointer;
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.3);
      }
      .cmd-palette-btn {
        width: auto;
        padding: 0 7px;
        font-size: 11px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      }
      .pin-btn {
        font-size: 11px;
        opacity: 0.45;
      }
      .pin-btn.pinned {
        opacity: 1;
      }
      .recent-closed {
        margin-top: auto;
        padding: 10px 8px 6px;
        border-top: 1px solid var(--mm-border);
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .recent-closed-head {
        font-size: 10.5px;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--mm-muted);
        padding: 0 4px 4px;
      }
      .recent-closed-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 5px 6px;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: var(--mm-muted);
        font-size: 12px;
        cursor: pointer;
        text-align: left;
      }
      .recent-closed-item:hover {
        background: var(--mm-raised);
        color: var(--mm-text);
      }
      .recent-closed-title {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        min-width: 0;
      }
      .recent-closed-restore {
        font-size: 11px;
        color: var(--mm-accent);
        flex: none;
      }
      .shell {
        display: flex;
        flex-direction: column;
        height: 100%;
      }
      .titlebar {
        height: 54px;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0 14px 0 92px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        background: rgba(15, 17, 22, 0.9);
        user-select: none;
      }
      .titlebar-left {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .brand-logo {
        width: 18px;
        height: 18px;
        border-radius: 5px;
        object-fit: cover;
        flex-shrink: 0;
        pointer-events: none;
      }
      .brand {
        font-size: 13px;
        font-weight: 600;
        line-height: 1;
        letter-spacing: 0.02em;
      }
      .titlebar-right {
        display: flex;
        align-items: center;
        gap: 4px;
      }
      .tb-divider {
        width: 1px;
        height: 14px;
        background: rgba(255, 255, 255, 0.12);
        margin: 0 3px;
        flex-shrink: 0;
      }
      .tb-icon-btn {
        width: 28px;
        height: 28px;
        box-sizing: border-box;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 0;
        border-radius: 6px;
        border: 1px solid transparent;
        background: transparent;
        color: #9aa0a6;
        cursor: pointer;
        flex-shrink: 0;
      }
      .tb-icon-btn:hover {
        background: rgba(255, 255, 255, 0.08);
        color: #e8eaed;
      }
      .tb-icon-btn.active {
        background: rgba(255, 255, 255, 0.1);
        border-color: rgba(255, 255, 255, 0.12);
        color: #e8eaed;
      }
      .body {
        flex: 1;
        display: grid;
        grid-template-columns: 220px minmax(0, 1fr);
        min-height: 0;
      }
      .body.sidebar-closed {
        grid-template-columns: minmax(0, 1fr);
      }
      .sidebar {
        border-right: 1px solid rgba(255, 255, 255, 0.08);
        display: flex;
        flex-direction: column;
        background: rgba(13, 15, 19, 0.95);
        min-height: 0;
      }
      .sidebar-header {
        height: 44px;
        box-sizing: border-box;
        padding: 0 10px;
        display: flex;
        align-items: center;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        flex-shrink: 0;
      }
      .session-search-wrap {
        padding: 8px 10px 4px;
        flex-shrink: 0;
      }
      .session-search {
        width: 100%;
        box-sizing: border-box;
        height: 28px;
        padding: 0 9px;
        border-radius: 7px;
        border: 1px solid rgba(255, 255, 255, 0.09);
        background: rgba(255, 255, 255, 0.04);
        color: #e8eaed;
        font-size: 12px;
        outline: none;
      }
      .session-search:focus {
        border-color: rgba(96, 165, 250, 0.55);
      }
      .s-rename-input {
        flex: 1;
        min-width: 0;
        height: 22px;
        padding: 0 6px;
        border-radius: 5px;
        border: 1px solid rgba(96, 165, 250, 0.7);
        background: #14171f;
        color: #e8eaed;
        font-size: 12.5px;
        outline: none;
      }
      .new-btn {
        width: 100%;
        height: 28px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: #2563eb;
        color: #fff;
        border: none;
        border-radius: 7px;
        padding: 0 10px;
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
      }
      .new-btn:hover:not(:disabled) {
        background: #1d4ed8;
      }
      .session-list {
        flex: 1;
        overflow-y: auto;
        padding: 8px 10px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .session-item {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 7px 8px;
        border-radius: 7px;
        cursor: pointer;
        font-size: 12.5px;
      }
      .session-item:hover {
        background: rgba(255, 255, 255, 0.06);
      }
      .session-item.active {
        background: rgba(37, 99, 235, 0.22);
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex-shrink: 0;
        background: #6b7280;
      }
      .dot-working {
        background: #60a5fa;
      }
      .dot-blocked {
        background: #fbbf24;
      }
      .dot-done {
        background: #34d399;
      }
      .dot-exited {
        background: #4b5563;
      }
      .s-title {
        flex: 1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .row-btn {
        background: transparent;
        border: none;
        color: #9aa0a6;
        cursor: pointer;
        padding: 2px;
        display: inline-flex;
      }
      .main {
        min-height: 0;
        min-width: 0;
        display: flex;
        flex-direction: column;
      }
      .session-view {
        flex: 1;
        min-height: 0;
      }
      .session-view[hidden] {
        display: none;
      }
      .welcome {
        margin: auto;
        text-align: center;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 10px;
      }
      .welcome-logo {
        width: 64px;
        height: 64px;
        border-radius: 16px;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
      }
      .welcome h1 {
        margin: 0;
        font-size: 22px;
      }
      .welcome p {
        margin: 0;
        color: #9aa0a6;
        font-size: 13px;
      }
      .start-btn {
        background: #2563eb;
        color: #fff;
        border: none;
        border-radius: 8px;
        padding: 9px 18px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
      }
      .modal-backdrop {
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.55);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 100;
      }
      .modal-card {
        background: #16181d;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 10px;
        max-width: 560px;
        width: 90%;
        max-height: 80vh;
        overflow: auto;
      }
      .modal-card-wide {
        max-width: 820px;
        border-radius: 12px;
        overflow: hidden;
        box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
      }
      .tag-filter-row {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        margin-top: 6px;
      }
      .tag-chip {
        padding: 1px 7px;
        border-radius: 999px;
        border: 1px solid var(--mm-border-strong);
        background: transparent;
        color: var(--mm-muted);
        font-size: 10.5px;
        cursor: pointer;
      }
      .tag-chip.active {
        border-color: var(--mm-accent);
        background: var(--mm-accent-soft);
        color: var(--mm-text);
      }
      .s-title-wrap {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .s-tags {
        display: flex;
        flex-wrap: wrap;
        gap: 3px;
      }
      .s-tag {
        font-size: 10px;
        color: var(--mm-accent);
      }
      .s-tag-input {
        width: 90px;
        padding: 2px 5px;
        border-radius: 4px;
        border: 1px solid var(--mm-accent);
        background: var(--mm-surface);
        color: var(--mm-text);
        font-size: 11px;
      }
    `,
  ];
}

customElements.define("metamong-app", MetamongApp);
