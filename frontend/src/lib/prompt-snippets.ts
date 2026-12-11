export interface PromptSnippet {
  id: string;
  title: string;
  content: string;
  builtIn?: boolean;
}

const STORAGE_KEY = "metamong.promptSnippets";

const BUILT_IN_SNIPPETS: PromptSnippet[] = [
  {
    id: "builtin_kpi_dashboard",
    title: "KPI + Trend Dashboard",
    content:
      "Build a dashboard with 3 KPI cards on top, a Vega-Lite trend chart below, and a summary data table.",
    builtIn: true,
  },
  {
    id: "builtin_table_compare",
    title: "Comparison Table",
    content:
      "Compare the items in a structured table card with key pros, cons, metrics, and a short recommendation.",
    builtIn: true,
  },
  {
    id: "builtin_weekly_report",
    title: "Weekly Status Report",
    content:
      "Create a weekly report page for {{team}} covering {{period}} with a markdown executive summary, a timeline of milestones, and a checklist of next actions.",
    builtIn: true,
  },
];

const VAR_PATTERN = /\{\{\s*([^{}\s][^{}]*?)\s*\}\}/g;

/** Extracts unique placeholder variable names (e.g. `{{period}}`) in order of appearance. */
export function extractSnippetVariables(content: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of content.matchAll(VAR_PATTERN)) {
    const name = match[1].trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

/** Replaces `{{var}}` placeholders with supplied values, keeping unfilled tokens intact. */
export function applySnippetVariables(content: string, values: Record<string, string>): string {
  return content.replace(VAR_PATTERN, (full, rawName: string) => {
    const key = rawName.trim();
    const val = values[key]?.trim();
    return val ? val : full;
  });
}

function readCustomSnippets(): PromptSnippet[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is PromptSnippet =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as PromptSnippet).id === "string" &&
          typeof (item as PromptSnippet).title === "string" &&
          typeof (item as PromptSnippet).content === "string",
      )
      .map((s) => ({ ...s, builtIn: false }));
  } catch {
    return [];
  }
}

function writeCustomSnippets(items: PromptSnippet[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore storage errors
  }
}

export function listPromptSnippets(): PromptSnippet[] {
  return [...readCustomSnippets(), ...BUILT_IN_SNIPPETS];
}

export function addPromptSnippet(title: string, content: string): PromptSnippet {
  const snippet: PromptSnippet = {
    id: `snip_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    title: title.trim() || "Snippet",
    content: content.trim(),
    builtIn: false,
  };
  const next = [snippet, ...readCustomSnippets()];
  writeCustomSnippets(next);
  return snippet;
}

export function deletePromptSnippet(id: string): void {
  const next = readCustomSnippets().filter((s) => s.id !== id);
  writeCustomSnippets(next);
}
