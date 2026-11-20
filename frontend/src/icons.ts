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
