import { msg } from "@lit/localize";
import type { SessionInfo } from "./wails";

/** One notice in the title bar list (docs/frontend.md). */
export interface Notice {
  id: string;
  sessionId: string;
  sessionTitle: string;
  text: string;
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
    return { ...base, text: msg("The session ended"), lines: [] };
  }
  const started = before === undefined || before.status === "exited";
  if (started && running(after) && after.warnings.length > 0) {
    return {
      ...base,
      text: msg("The work folder has settings files. They can change how the agent works."),
      lines: [...after.warnings],
    };
  }
  return null;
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
    typeof n.text === "string" &&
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
