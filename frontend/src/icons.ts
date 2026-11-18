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
