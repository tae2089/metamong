/** Chat display settings shared by every open chat and kept in localStorage. */

export const fontSizes = { small: "12px", normal: "13px", large: "15px" } as const;
export const chatWidths = { narrow: "60ch", normal: "72ch", wide: "100%" } as const;

type FontSize = keyof typeof fontSizes;
type ChatWidth = keyof typeof chatWidths;

export interface ChatDisplay {
  fontSize: FontSize;
  width: ChatWidth;
}

export const defaultDisplay: ChatDisplay = { fontSize: "normal", width: "normal" };

/** Fired on window after a change so other open chats can follow it. */
export const displayChangeEvent = "metamong-chat-display";

const storageKey = "metamong.chat-display";

function pick<K extends string>(choices: Record<K, string>, value: unknown, fallback: K): K {
  return typeof value === "string" && Object.hasOwn(choices, value) ? (value as K) : fallback;
}

export function parseDisplay(value: unknown): ChatDisplay {
  const saved = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    fontSize: pick(fontSizes, saved.fontSize, defaultDisplay.fontSize),
    width: pick(chatWidths, saved.width, defaultDisplay.width),
  };
}

export function loadDisplay(): ChatDisplay {
  try {
    return parseDisplay(JSON.parse(localStorage.getItem(storageKey) ?? "null"));
  } catch {
    // Unreadable storage or a broken value: the spec says to use the defaults.
    return defaultDisplay;
  }
}

/** Saves the display and tells every open chat. A failed save still applies it. */
export function changeDisplay(display: ChatDisplay) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(display));
  } catch (error) {
    console.warn("chat display not saved", error);
  }
  window.dispatchEvent(new CustomEvent<ChatDisplay>(displayChangeEvent, { detail: display }));
}
