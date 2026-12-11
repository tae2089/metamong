import type { SavedBoxes } from "./canvas-layout";
import { sanitizeSurfacesForExport } from "./dashboard-snapshots";
import type { ChatMessage, Surface } from "./wails";

export interface SessionBackup {
  version: 1;
  exportedAt: string;
  title: string;
  tags: string[];
  surfaces: Surface[];
  layouts: SavedBoxes;
  messages: Array<{ role: string; text: string }>;
}

export function buildSessionBackup(input: {
  title: string;
  tags: string[];
  surfaces: Surface[];
  layouts: SavedBoxes;
  messages: ChatMessage[];
}): SessionBackup {
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    title: input.title,
    tags: [...input.tags],
    surfaces: sanitizeSurfacesForExport(input.surfaces),
    layouts: { ...input.layouts },
    messages: input.messages.map((m) => ({ role: m.role, text: m.text })),
  };
}

export function parseSessionBackup(raw: string): SessionBackup | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const obj = parsed as Partial<SessionBackup>;
  if (obj.version !== 1 || !Array.isArray(obj.surfaces)) return undefined;
  return {
    version: 1,
    exportedAt: typeof obj.exportedAt === "string" ? obj.exportedAt : new Date().toISOString(),
    title: typeof obj.title === "string" ? obj.title : "Imported session",
    tags: Array.isArray(obj.tags) ? obj.tags.filter((t): t is string => typeof t === "string") : [],
    surfaces: obj.surfaces,
    layouts:
      obj.layouts && typeof obj.layouts === "object" && !Array.isArray(obj.layouts)
        ? obj.layouts
        : {},
    messages: Array.isArray(obj.messages) ? obj.messages : [],
  };
}
