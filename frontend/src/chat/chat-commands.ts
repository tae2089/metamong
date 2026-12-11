import type { ComposerCommand } from "../lib/wails";

export type ComposerMenu = "none" | "model" | "effort" | "permission" | "snippets";

export const THINKING_LEVELS: Array<{
  id: string;
  label: string;
  short: string;
  desc: string;
  bars: number;
}> = [
  { id: "off", label: "Off", short: "Off", desc: "Direct response, no thinking", bars: 0 },
  { id: "minimal", label: "Minimal", short: "Min", desc: "Quick sanity check", bars: 1 },
  { id: "low", label: "Low", short: "Low", desc: "Light reasoning", bars: 1 },
  { id: "medium", label: "Medium", short: "Med", desc: "Balanced speed & depth", bars: 2 },
  { id: "high", label: "High", short: "High", desc: "Deep multi-step reasoning", bars: 3 },
  { id: "xhigh", label: "Extra High", short: "XHigh", desc: "Extended deep analysis", bars: 3 },
  { id: "max", label: "Max", short: "Max", desc: "Maximum reasoning budget", bars: 3 },
];

export const PERMISSION_MODES: Array<{ id: string; label: string; desc: string }> = [
  { id: "auto", label: "Auto", desc: "Run tools automatically without prompting" },
  { id: "manual", label: "Manual", desc: "Ask for approval before running tools" },
  { id: "plan", label: "Plan", desc: "Plan first without mutating files or state" },
];

export const BUILTIN_COMMANDS: ComposerCommand[] = [
  { name: "compact", kind: "builtin", description: "Summarize conversation to save context" },
  { name: "clear", kind: "builtin", description: "Clear conversation history in this session" },
  { name: "fork", kind: "builtin", description: "Branch from an earlier message" },
];

/** Returns slash commands matching the active `/...` draft prefix. */
export function filterSlashCommands(
  commands: ComposerCommand[],
  draft: string,
  slashDismissed: boolean,
): ComposerCommand[] {
  if (slashDismissed) return [];
  if (!draft.startsWith("/") || /\s/.test(draft)) return [];
  const query = draft.slice(1).toLowerCase();
  const byName = new Map<string, ComposerCommand>();
  for (const cmd of BUILTIN_COMMANDS) {
    byName.set(cmd.name, cmd);
  }
  for (const cmd of commands) {
    if (!byName.has(cmd.name)) {
      byName.set(cmd.name, cmd);
    }
  }
  return Array.from(byName.values()).filter(
    (c) =>
      c.name.toLowerCase().includes(query) || (c.description ?? "").toLowerCase().includes(query),
  );
}

/** Formats milliseconds into a compact human-readable duration (e.g. `1.2s`, `2m 5s`). */
export function formatDuration(ms: number): string {
  if (ms >= 60000) {
    const mins = Math.floor(ms / 60000);
    const secs = Math.round((ms % 60000) / 1000);
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  }
  if (ms >= 1000) {
    const secs = ms >= 10000 ? Math.round(ms / 1000) : Number((ms / 1000).toFixed(1));
    return `${secs}s`;
  }
  return `${ms}ms`;
}

/** Formats an ISO timestamp string into locale short time, or empty string if invalid. */
export function formatTimestamp(ts?: string): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
