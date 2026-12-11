export type UIDensity = "comfortable" | "compact";

export interface UIPrefs {
  density: UIDensity;
  fontScale: number;
}

export const UI_PREFS_CHANGE_EVENT = "metamong-ui-prefs-change";
const STORAGE_KEY = "metamong.uiPrefs";
const MIN_SCALE = 0.85;
const MAX_SCALE = 1.25;

function clampFontScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.round(Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale)) * 100) / 100;
}

export function readUIPrefs(): UIPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { density: "comfortable", fontScale: 1 };
    const parsed = JSON.parse(raw) as Partial<UIPrefs>;
    return {
      density: parsed.density === "compact" ? "compact" : "comfortable",
      fontScale: clampFontScale(parsed.fontScale ?? 1),
    };
  } catch {
    return { density: "comfortable", fontScale: 1 };
  }
}

function applyUIPrefs(prefs: UIPrefs): void {
  const root = document.documentElement;
  if (!root) return;
  root.dataset.density = prefs.density;
  root.style.setProperty("--mm-font-scale", String(prefs.fontScale));
  root.style.fontSize = `${Math.round(prefs.fontScale * 100)}%`;
}

export function setUIPrefs(patch: Partial<UIPrefs>): UIPrefs {
  const next: UIPrefs = {
    ...readUIPrefs(),
    ...patch,
  };
  next.fontScale = clampFontScale(next.fontScale);
  next.density = next.density === "compact" ? "compact" : "comfortable";
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  applyUIPrefs(next);
  window.dispatchEvent(new CustomEvent<UIPrefs>(UI_PREFS_CHANGE_EVENT, { detail: next }));
  return next;
}

export function initUIPrefs(): UIPrefs {
  const prefs = readUIPrefs();
  applyUIPrefs(prefs);
  return prefs;
}
