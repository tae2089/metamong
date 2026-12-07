// Metamong embedded Pi extension.
// Registers render_ui and request_input tools backed by Metamong's local HTTP
// tool API, and optionally gates mutating built-in tools via RPC extension UI.

const API_URL = process.env.METAMONG_API_URL || "";
const API_TOKEN = process.env.METAMONG_API_TOKEN || "";
const PERMISSION_MODE = process.env.METAMONG_PERMISSION_MODE || "auto";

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
      'Draw or update one card (surface) on the Metamong canvas. Use kind "vega-lite" for charts (inline data only; no external URLs), kind "table" for sortable/filterable data tables, kind "a2ui" for A2UI v1.0 screens, and kind "whiteboard" for Excalidraw-style diagrams/sketches. Calling again with the same surface_id replaces that card.',
    promptSnippet:
      "Draw or update an A2UI screen, Vega-Lite chart, interactive data table, or Whiteboard diagram on the Metamong canvas next to the chat.",
    promptGuidelines: [
      "When the user asks for a UI, screen, chart, graph, table, diagram, flowchart, architecture sketch, or dashboard, draw it on the canvas with render_ui instead of writing HTML files or ASCII art.",
      'Use kind "vega-lite" for charts (inline data.values only), kind "table" for tabular data ({ columns?: [{ key, label?, align?, format? }], rows: [...], caption?, pageSize?, defaultSort?: { key, dir } }), kind "a2ui" for interactive screens or forms, and kind "whiteboard" for diagrams/architecture sketches/flowcharts ({ elements: [{ id, type: "rect"|"ellipse"|"diamond"|"arrow"|"line"|"text"|"path", x, y, w, h, x2, y2, from, to, points, label, stroke, fill }] }).',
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
          enum: ["a2ui", "vega-lite", "whiteboard", "table"],
          description:
            'Payload format: "a2ui", "vega-lite", "whiteboard", or "table".',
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
            'A2UI v1.0 message list array (for "a2ui"), Vega-Lite spec JSON object (for "vega-lite"), { elements: [...] } diagram JSON object (for "whiteboard"), or { columns?: [...], rows: [...] } JSON object (for "table").',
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
          description: "A2UI v1.0 message list containing input components.",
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
