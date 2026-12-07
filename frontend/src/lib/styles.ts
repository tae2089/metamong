import { css } from "lit";

/** Reads --mm-* tokens of an element; an unset token gives undefined. */
export function cssTokens(host: Element): (name: string) => string | undefined {
  const style = getComputedStyle(host);
  return (name) => style.getPropertyValue(name).trim() || undefined;
}

/** Shared button looks. Shadow DOM blocks global CSS, so components add these. */
export const controls = css`
  button {
    font: inherit;
    color: var(--mm-text);
    background: transparent;
    border: 1px solid transparent;
    border-radius: 6px;
    padding: 4px 10px;
    cursor: pointer;
  }
  button:hover {
    background: var(--mm-raised);
  }
  button:focus-visible {
    outline: 2px solid var(--mm-accent);
    outline-offset: 1px;
  }
  button.outline {
    border-color: var(--mm-border-strong);
  }
  button.icon {
    display: inline-grid;
    place-items: center;
    width: 26px;
    height: 26px;
    padding: 0;
    color: var(--mm-muted);
  }
  button.icon:hover {
    color: var(--mm-text);
  }
  button.icon svg {
    width: 16px;
    height: 16px;
  }
`;
