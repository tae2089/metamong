import { svg } from "lit";

/** A circular arrow for "reopen session", drawn at the given pixel size. */
export function reopenIcon(size: number) {
  return svg`<svg
    viewBox="0 0 16 16"
    width=${size}
    height=${size}
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
  >
    <path d="M13 8a5 5 0 1 1-1.5-3.5M13 2.5v3h-3" />
  </svg>`;
}

/** A box with an outgoing arrow for "open in a new tab". */
export function newTabIcon(size: number) {
  return svg`<svg
    viewBox="0 0 16 16"
    width=${size}
    height=${size}
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
  >
    <path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" />
  </svg>`;
}

/** A counter-clockwise arrow for "rewind to before this message". */
export function rewindIcon(size: number) {
  return svg`<svg
    viewBox="0 0 16 16"
    width=${size}
    height=${size}
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
  >
    <path d="M3 8a5 5 0 1 0 1.5-3.5M3 2.5v3h3" />
  </svg>`;
}

/** Two stacked sheets for "copy". */
export function copyIcon(size: number) {
  return svg`<svg
    viewBox="0 0 16 16"
    width=${size}
    height=${size}
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
  >
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
    <path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
  </svg>`;
}

/** A check mark for a finished action. */
export function checkIcon(size: number) {
  return svg`<svg
    viewBox="0 0 16 16"
    width=${size}
    height=${size}
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
  >
    <path d="M3 8.5 6.5 12 13 4.5" />
  </svg>`;
}

/** An X for "close". */
export function closeIcon(size: number) {
  return svg`<svg
    viewBox="0 0 16 16"
    width=${size}
    height=${size}
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
  >
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>`;
}

/** A chevron pointing up, or down when down is true. */
export function chevronIcon(size: number, down: boolean) {
  return svg`<svg
    viewBox="0 0 16 16"
    width=${size}
    height=${size}
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    aria-hidden="true"
  >
    <path d=${down ? "M3.5 6 8 10.5 12.5 6" : "M3.5 10 8 5.5 12.5 10"} />
  </svg>`;
}

/** A terminal window with a prompt, for "show the terminal". */
export function terminalIcon(size: number) {
  return svg`<svg
    viewBox="0 0 16 16"
    width=${size}
    height=${size}
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    aria-hidden="true"
  >
    <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
    <path d="M4.5 6.5 6.5 8 4.5 9.5M8 10h3" />
  </svg>`;
}

/** A gear for "display settings". */
export function gearIcon(size: number) {
  return svg`<svg
    viewBox="0 0 16 16"
    width=${size}
    height=${size}
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    aria-hidden="true"
  >
    <circle cx="8" cy="8" r="2" />
    <path
      d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.6 3.6l1.05 1.05M11.35 11.35l1.05 1.05M3.6 12.4l1.05-1.05M11.35 4.65l1.05-1.05"
    />
    <circle cx="8" cy="8" r="4.25" />
  </svg>`;
}

function strokeIcon(size: number, path: string) {
  return svg`<svg
    viewBox="0 0 16 16"
    width=${size}
    height=${size}
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d=${path} />
  </svg>`;
}

/** A plus sign for "attach". */
export function plusIcon(size: number) {
  return strokeIcon(size, "M8 3v10M3 8h10");
}

/** A slash in a rounded square for "commands". */
export function slashIcon(size: number) {
  return strokeIcon(
    size,
    "M10 4 6 12M4 2.5h8a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 12V4A1.5 1.5 0 0 1 4 2.5",
  );
}

/** A page with a folded corner for "choose file". */
export function fileIcon(size: number) {
  return strokeIcon(
    size,
    "M9 2H4.5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V5.5L9 2v3.5h3.5",
  );
}

/** A list with a plus for "add to queue". */
export function queueIcon(size: number) {
  return strokeIcon(size, "M2.5 4h7M2.5 8h7M2.5 12h4M12 9.5v4M10 11.5h4");
}

/** An upward arrow for "send". */
export function arrowUpIcon(size: number) {
  return strokeIcon(size, "M8 13V3M4 7l4-4 4 4");
}

/** A filled square for "stop". */
export function stopIcon(size: number) {
  return svg`<svg viewBox="0 0 16 16" width=${size} height=${size} fill="currentColor">
    <rect x="4" y="4" width="8" height="8" rx="1.5" />
  </svg>`;
}

/** A pencil for tools that edit a file. */
export function pencilIcon(size: number) {
  return strokeIcon(size, "M10.5 2.5 13.5 5.5 6 13H3v-3zM9 4l3 3");
}

/** A magnifier for tools that search. */
export function searchIcon(size: number) {
  return strokeIcon(size, "M7 2.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9M10.25 10.25 13.5 13.5");
}

/** A globe for tools that reach the web. */
export function globeIcon(size: number) {
  return strokeIcon(
    size,
    "M8 2a6 6 0 1 1 0 12A6 6 0 0 1 8 2M2 8h12M8 2c-2 2-2 10 0 12M8 2c2 2 2 10 0 12",
  );
}

/** A four-point sparkle for subagents. */
export function sparkleIcon(size: number) {
  return strokeIcon(
    size,
    "M8 2c.5 3 1 3.5 4 4-3 .5-3.5 1-4 4-.5-3-1-3.5-4-4 3-.5 3.5-1 4-4M12.5 10.5v3M11 12h3",
  );
}

/** A framed picture for Metamong's own screen tools. */
export function screenIcon(size: number) {
  return strokeIcon(
    size,
    "M3.5 2.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1M2.5 6h11M6 6v7.5",
  );
}

/** A plug for tools from other MCP servers. */
export function plugIcon(size: number) {
  return strokeIcon(size, "M6 2v3M10 2v3M4.5 5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11v3");
}

/** A wrench for any other tool. */
export function wrenchIcon(size: number) {
  return strokeIcon(
    size,
    "M10.5 2.5a3 3 0 0 0-2.8 4L2.5 11.7a1.3 1.3 0 0 0 1.8 1.8L9.5 8.3a3 3 0 0 0 4-2.8L11.8 7.2 10 6.5l-.7-1.8z",
  );
}

/** A shield for permission requests. */
export function shieldIcon(size: number) {
  return strokeIcon(
    size,
    "M8 1.75 13 3.5v4c0 3.1-2.1 5.6-5 6.75C5.1 13.1 3 10.6 3 7.5v-4zM5.75 8l1.6 1.6L10.5 6.5",
  );
}

/** A bent arrow for "steer into the response". */
export function steerIcon(size: number) {
  return strokeIcon(size, "M3 3.5h4.5a4 4 0 0 1 4 4v5M9 10l2.5 2.5L14 10");
}

/** A bin for "delete". */
export function trashIcon(size: number) {
  return strokeIcon(size, "M2.5 4.5h11M6.5 4.5V3h3v1.5M4 4.5l.6 9h6.8l.6-9");
}

/** Lines with a return arrow for "wrap lines". */
export function wrapIcon(size: number) {
  return strokeIcon(size, "M2.5 4h11M2.5 8h9a2 2 0 0 1 0 4H8M9.5 10.5 8 12l1.5 1.5M2.5 12h3");
}

/** A window with a left sidebar pane for toggling the sessions sidebar. */
export function sidebarLeftIcon(size: number) {
  return svg`<svg
    viewBox="0 0 16 16"
    width=${size}
    height=${size}
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <rect x="2" y="2.5" width="12" height="11" rx="1.75" />
    <path d="M6 2.5v11" />
  </svg>`;
}

/** A window with a right sidebar pane for toggling the chat panel. */
export function sidebarRightIcon(size: number) {
  return svg`<svg
    viewBox="0 0 16 16"
    width=${size}
    height=${size}
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <rect x="2" y="2.5" width="12" height="11" rx="1.75" />
    <path d="M10 2.5v11" />
  </svg>`;
}

/** Four modular blocks for "Mods". */
export function modsIcon(size: number) {
  return svg`<svg
    viewBox="0 0 16 16"
    width=${size}
    height=${size}
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
    <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
    <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
    <rect x="9" y="9" width="4.5" height="4.5" rx="1" />
  </svg>`;
}

/** A git-branch fork symbol for branching from a message. */
export function forkIcon(size: number) {
  return strokeIcon(
    size,
    "M5 3.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3M11 3.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3M5 10.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3M5 6.5v4M11 6.5c0 2.5-6 1.5-6 4",
  );
}
