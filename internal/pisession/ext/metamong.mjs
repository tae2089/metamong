// Metamong embedded Pi extension.
// Registers render_ui and request_input tools backed by Metamong's local HTTP
// tool API, and optionally gates mutating built-in tools via RPC extension UI.

const API_URL = process.env.METAMONG_API_URL || "";
const API_TOKEN = process.env.METAMONG_API_TOKEN || "";
const PERMISSION_MODE = process.env.METAMONG_PERMISSION_MODE || "auto";
const A2UI_PAYLOAD_LIMIT =
  "Keep each A2UI message list to 20,000 JSON values, including the arrays and objects themselves.";

const GATED_TOOLS = new Set(["bash", "edit", "write"]);
const sessionAllowedTools = new Set();

async function callMetamongAPI(path, params, signal) {
  if (!API_URL || !API_TOKEN) {
    throw new Error("Metamong API environment is not configured");
  }
  const resp = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${API_TOKEN}`,
    },
    body: JSON.stringify(params ?? {}),
    signal,
  });
  const text = await resp.text();
  let parsed = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { error: text || `HTTP ${resp.status}` };
  }
  if (!resp.ok) {
    throw new Error(parsed.error || `HTTP ${resp.status}`);
  }
  return parsed;
}

export default function metamongExtension(pi) {
  pi.on("tool_call", async (event, ctx) => {
    const toolName = event?.toolName;
    if (!GATED_TOOLS.has(toolName)) {
      return undefined;
    }
    if (PERMISSION_MODE === "plan") {
      return {
        block: true,
        reason: `Tool "${toolName}" is blocked in plan mode (read-only).`,
      };
    }
    if (PERMISSION_MODE !== "manual") {
      return undefined;
    }
    if (sessionAllowedTools.has(toolName)) {
      return undefined;
    }
    if (!ctx?.hasUI || !ctx?.ui?.select) {
      return undefined;
    }

    let detail = "";
    if (toolName === "bash" && event.input?.command) {
      detail = String(event.input.command);
    } else if (event.input?.path) {
      detail = String(event.input.path);
    }
    const title = JSON.stringify({
      kind: "metamong_permission",
      tool: toolName,
      detail,
    });
    const choice = await ctx.ui.select(
      title,
      ["allow", "allow_session", "deny"],
      { timeout: 60000 },
    );
    if (choice === "allow") {
      return undefined;
    }
    if (choice === "allow_session") {
      sessionAllowedTools.add(toolName);
      return undefined;
    }
    return {
      block: true,
      reason:
        choice && choice.startsWith("deny:")
          ? choice.slice(5)
          : "Denied by user",
    };
  });

  pi.registerTool({
    name: "render_ui",
    label: "Render UI",
    description:
      'Draw or update one card (surface) on the Metamong canvas. Supported kinds: "vega-lite" (charts, inline data only), "table" (sortable/filterable tables), "kpi" (metric scorecards + sparklines), "kanban" (drag-and-drop boards), "diff" (text diff or JSON tree), "markdown" (formatted report with TOC), "timeline" (milestones/gantt), "mermaid" (Mermaid sequence/ERD/state/flowchart diagrams), "logs" (filterable structured log viewer), "checklist" (interactive runbook/checklist with progress), "calendar" (month event calendar), "a2ui" (interactive A2UI v1.0 screens), and "whiteboard" (freeform editable sketches). Calling again with the same surface_id replaces that card.',
    promptSnippet:
      "Draw or update a chart, KPI scorecard, data table, Kanban board, diff/JSON viewer, Markdown report, timeline, Mermaid diagram, log viewer, checklist, calendar, A2UI screen, or Whiteboard on the Metamong canvas.",
    promptGuidelines: [
      "When the user asks for a UI, screen, chart, metrics, table, board, diff, JSON explorer, report, timeline, sequence/ERD diagram, logs, checklist/runbook, calendar, or dashboard, draw it on the canvas with render_ui instead of writing HTML files or ASCII art.",
      'Choose the best kind: "kpi" ({ items: [{ label, value, delta?, trend?, unit?, status?, sparkline?, subtitle? }], columns? }), "vega-lite" (inline data.values only), "table" ({ columns?: [{ key, label?, align?, format? }], rows: [...], caption?, pageSize?, defaultSort?: { key, dir } }), "kanban" ({ columns: [{ id, title, color?, cards: [{ id, title, description?, tag?, priority?, assignee? }] }] }), "diff" ({ before, after, beforeLabel?, afterLabel?, mode? } or { json, label? }), "markdown" ({ content, showToc? }), "timeline" ({ items: [{ id?, title, start, end?, group?, status?, description? }], view? }), "mermaid" ({ code, caption? }), "logs" ({ entries: [{ timestamp?, level?, service?, message, fields? }] }), "checklist" ({ items: [{ id?, text, checked?, group?, note? }] }), "calendar" ({ month?: "YYYY-MM", events: [{ id?, title, date: "YYYY-MM-DD", time?, color?, category?, description? }] }), "a2ui" (interactive screens/forms), and "whiteboard" ({ elements: [...] }).',
      "Reuse the same surface_id to update an existing card in place. Use layout (12-column grid) and page (named tabs) to organize multiple cards.",
      'For row details, draw a surface with display "panel" and trigger it with an A2UI event action named "open" and context {"surface_id": "detail-id"}.',
      'For Agent follow-up buttons on a card, use A2UI event "metamong_agent" with context {"action": "name", "arguments": {}}. When the user sends "[canvas] " followed by JSON, handle the action and update the target surface.',
    ],
    parameters: {
      type: "object",
      properties: {
        surface_id: {
          type: "string",
          description:
            "Card identifier; reusing the same value replaces the existing card.",
        },
        kind: {
          type: "string",
          enum: [
            "a2ui",
            "vega-lite",
            "whiteboard",
            "table",
            "kpi",
            "kanban",
            "diff",
            "markdown",
            "timeline",
            "mermaid",
            "logs",
            "checklist",
            "calendar",
          ],
          description:
            'Payload format: "a2ui", "vega-lite", "whiteboard", "table", "kpi", "kanban", "diff", "markdown", "timeline", "mermaid", "logs", "checklist", or "calendar".',
        },
        title: {
          type: "string",
          description: "Card title shown as plain text.",
        },
        payload: {
          anyOf: [
            { type: "object", additionalProperties: true },
            { type: "array" },
          ],
          description:
            'Payload matching kind: A2UI v1.0 array ("a2ui"), Vega-Lite spec ("vega-lite"), { elements } ("whiteboard"), { columns?, rows } ("table"), { items } ("kpi" / "timeline" / "checklist"), { columns } ("kanban"), { before, after } or { json } ("diff"), { content } ("markdown"), { code } ("mermaid"), { entries } ("logs"), or { month?, events } ("calendar"). ' +
            A2UI_PAYLOAD_LIMIT,
        },
        layout: {
          type: "object",
          properties: {
            x: { type: "integer", minimum: 0, maximum: 11 },
            y: { type: "integer", minimum: 0, maximum: 1000 },
            w: { type: "integer", minimum: 2, maximum: 12 },
            h: { type: "integer", minimum: 2, maximum: 40 },
          },
          required: ["x", "y", "w", "h"],
          description: "Optional 12-column grid position.",
        },
        page: {
          type: "string",
          description:
            "Optional tab name (1-40 chars). Omit to keep current page.",
        },
        display: {
          type: "string",
          enum: ["card", "panel"],
          description: '"card" (default) or "panel" for slide-over details.',
        },
      },
      required: ["surface_id", "kind", "payload"],
    },
    async execute(_toolCallId, params, signal) {
      const normalized = { ...(params ?? {}) };
      if (typeof normalized.payload === "string") {
        try {
          normalized.payload = JSON.parse(normalized.payload);
        } catch {
          // Leave as-is so the Go validator reports the exact error.
        }
      }
      const result = await callMetamongAPI(
        "/api/render_ui",
        normalized,
        signal,
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        details: result,
      };
    },
  });

  pi.registerTool({
    name: "request_input",
    label: "Request Input",
    description:
      "Show an A2UI v1.0 form card on the Metamong canvas and wait until the user submits, cancels, or times out. Returns {status, values}.",
    promptSnippet:
      "Show an A2UI form on the Metamong canvas and wait for structured user input.",
    promptGuidelines: [
      "When you need structured values or a choice from the user, call request_input with an A2UI v1.0 form whose submit button uses an event action binding input paths.",
    ],
    parameters: {
      type: "object",
      properties: {
        surface_id: {
          type: "string",
          description:
            "Form card identifier; a new request on the same ID cancels the waiting one.",
        },
        title: {
          type: "string",
          description: "Form card title.",
        },
        payload: {
          type: "array",
          description: `A2UI v1.0 message list containing input components. ${A2UI_PAYLOAD_LIMIT}`,
        },
        page: {
          type: "string",
          description: "Optional tab name (1-40 chars).",
        },
        timeout_seconds: {
          type: "integer",
          minimum: 1,
          maximum: 3300,
          description: "Wait limit in seconds (default 3300).",
        },
      },
      required: ["surface_id", "payload"],
    },
    async execute(_toolCallId, params, signal) {
      const normalized = { ...(params ?? {}) };
      if (typeof normalized.payload === "string") {
        try {
          normalized.payload = JSON.parse(normalized.payload);
        } catch {
          // Leave as-is so the Go validator reports the exact error.
        }
      }
      const result = await callMetamongAPI(
        "/api/request_input",
        normalized,
        signal,
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        details: result,
      };
    },
  });
}
