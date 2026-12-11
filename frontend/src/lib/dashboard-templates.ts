import type { Layout } from "./wails";

export interface DashboardTemplateCard {
  id: string;
  title: string;
  kind: string;
  box?: Layout;
}

export interface DashboardTemplate {
  id: string;
  name: string;
  createdAt: string;
  cards: DashboardTemplateCard[];
}

const STORAGE_KEY = "metamong.dashboardTemplates";
const MAX_TEMPLATES = 50;

export function readDashboardTemplates(): DashboardTemplate[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is DashboardTemplate =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as DashboardTemplate).id === "string" &&
        typeof (item as DashboardTemplate).name === "string" &&
        Array.isArray((item as DashboardTemplate).cards),
    );
  } catch {
    return [];
  }
}

function writeDashboardTemplates(templates: DashboardTemplate[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(templates.slice(0, MAX_TEMPLATES)));
  } catch {
    // ignore storage errors
  }
}

export function saveDashboardTemplate(
  name: string,
  cards: DashboardTemplateCard[],
): DashboardTemplate {
  const trimmed = name.trim() || "Untitled template";
  const tpl: DashboardTemplate = {
    id: `tpl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: trimmed,
    createdAt: new Date().toISOString(),
    cards: cards.map((c) => ({
      id: c.id,
      title: c.title,
      kind: c.kind,
      ...(c.box ? { box: { ...c.box } } : {}),
    })),
  };
  const next = [tpl, ...readDashboardTemplates()];
  writeDashboardTemplates(next);
  return tpl;
}

export function deleteDashboardTemplate(id: string): void {
  const next = readDashboardTemplates().filter((t) => t.id !== id);
  writeDashboardTemplates(next);
}

/** Builds a prompt that instructs the agent to recreate a saved dashboard layout. */
export function formatTemplatePrompt(tpl: DashboardTemplate): string {
  const lines = tpl.cards.map((c, idx) => {
    const pos = c.box ? ` (layout: x=${c.box.x}, y=${c.box.y}, w=${c.box.w}, h=${c.box.h})` : "";
    return `${idx + 1}. "${c.title || c.id}" [kind: ${c.kind}, id: ${c.id}]${pos}`;
  });
  return [
    `Apply the "${tpl.name}" dashboard template using render_ui with these cards:`,
    ...lines,
  ].join("\n");
}
