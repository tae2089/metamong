import { msg } from "@lit/localize";
import type { SessionInfo } from "./wails";

/** What a notice tells; its text is chosen when drawn, in the current language. */
export type NoticeKind = "ended" | "settings";

/** One notice in the title bar list (docs/frontend.md). */
export interface Notice {
  id: string;
  sessionId: string;
  sessionTitle: string;
  kind?: NoticeKind;
  /** The text of a notice stored before notices had a kind, in the language it was made in. */
  text?: string;
  /** Extra lines, such as settings file paths; drawn as text only. */
  lines: string[];
}

export type NoticeDraft = Omit<Notice, "id">;

/** localStorage key for the notices not yet confirmed. */
const noticesKey = "metamong.notices";
const maxNotices = 100;

/** True while the session has an agent that has not ended. */
export function running(s: SessionInfo): boolean {
  return s.status !== "exited" && s.status !== "closed";
}

/**
 * The notice a session change raises, or null. `before` is undefined for a
 * session first seen through an event, that is a new session.
 */
export function noticeFor(before: SessionInfo | undefined, after: SessionInfo): NoticeDraft | null {
  const base = { sessionId: after.session_id, sessionTitle: after.title };
  if (before && running(before) && after.status === "exited") {
    return { ...base, kind: "ended", lines: [] };
  }
  const started = before === undefined || before.status === "exited";
  if (started && running(after) && after.warnings.length > 0) {
    return { ...base, kind: "settings", lines: [...after.warnings] };
  }
  return null;
}

/** What a desktop notification tells (docs/spec.md §4.7). */
export type AlertKind = "finished" | "waiting" | "ended";

/**
 * The notification title for a session title. The title can hold the first
 * lines of a message, so it keeps one line and drops the control and format
 * characters NotificationService refuses (docs/spec.md §4.7).
 */
export function alertTitle(title: string): string {
  const line = title
    .replace(/\p{Cc}+/gu, " ")
    .replace(/\p{Cf}/gu, "")
    .replace(/ {2,}/g, " ")
    .trim();
  return line || msg("New session");
}

/**
 * The desktop notification a session change raises, or null. `before` is
 * undefined for a session first seen through an event.
 */
export function alertFor(before: SessionInfo | undefined, after: SessionInfo): AlertKind | null {
  if (!before || !running(before)) return null;
  if (before.status === "working" && after.status === "done") return "finished";
  if (before.status !== "blocked" && after.status === "blocked") return "waiting";
  if (after.status === "exited") return "ended";
  return null;
}

/** The desktop notification body in the current UI language. */
export function alertText(kind: AlertKind): string {
  switch (kind) {
    case "finished":
      return msg("Claude finished responding");
    case "waiting":
      return msg("Claude is waiting for your answer");
    case "ended":
      return msg("The session ended");
  }
}

/** The notice text in the current UI language. */
export function noticeText(n: Notice): string {
  switch (n.kind) {
    case "ended":
      return msg("The session ended");
    case "settings":
      return msg("The work folder has settings files. They can change how the agent works.");
    default:
      return n.text ?? "";
  }
}

let seq = 0;

/** The list with the draft first, holding at most 100 notices. */
export function addNotice(list: readonly Notice[], draft: NoticeDraft): Notice[] {
  seq++;
  const id = `${Date.now().toString(36)}-${seq.toString(36)}`;
  return [{ ...draft, id }, ...list].slice(0, maxNotices);
}

function isNotice(v: unknown): v is Notice {
  if (typeof v !== "object" || v === null) return false;
  const n = v as Record<string, unknown>;
  return (
    typeof n.id === "string" &&
    typeof n.sessionId === "string" &&
    typeof n.sessionTitle === "string" &&
    (n.kind === "ended" ||
      n.kind === "settings" ||
      (n.kind === undefined && typeof n.text === "string")) &&
    Array.isArray(n.lines) &&
    n.lines.every((l) => typeof l === "string")
  );
}

/** Missing, blocked or broken storage reads as no notices. */
export function readNotices(): Notice[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(noticesKey) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isNotice).slice(0, maxNotices) : [];
  } catch {
    return [];
  }
}

export function writeNotices(list: readonly Notice[]) {
  try {
    localStorage.setItem(noticesKey, JSON.stringify(list.slice(0, maxNotices)));
  } catch {
    // The notices only last for this run when storage is blocked.
  }
}
