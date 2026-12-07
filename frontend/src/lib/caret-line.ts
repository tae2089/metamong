/**
 * Styles copied to the measuring copy of a textarea, so its text wraps at
 * the same places as the textarea's.
 */
const copiedStyles = [
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "font-variant",
  "font-stretch",
  "line-height",
  "letter-spacing",
  "word-spacing",
  "text-indent",
  "text-transform",
  "tab-size",
  "padding-top",
  "padding-left",
  "padding-right",
  "padding-bottom",
] as const;

/**
 * Returns the vertical offset of each index in the editor's text as laid
 * out by the editor, soft wraps included. It lays the text out in a hidden
 * copy with the same width and font, and reads the top of an empty marker
 * placed at each index.
 */
function lineTops(editor: HTMLTextAreaElement, indexes: number[]): number[] {
  const style = getComputedStyle(editor);
  const copy = document.createElement("div");
  for (const name of copiedStyles) copy.style.setProperty(name, style.getPropertyValue(name));
  const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  Object.assign(copy.style, {
    position: "absolute",
    visibility: "hidden",
    left: "-10000px",
    top: "0",
    boxSizing: "content-box",
    width: `${Math.max(editor.clientWidth - (padding || 0), 0)}px`,
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    wordBreak: style.wordBreak,
  });
  document.body.append(copy);
  try {
    const text = editor.value;
    return indexes.map((index) => {
      const marker = document.createElement("span");
      copy.replaceChildren(text.slice(0, index), marker, text.slice(index));
      return marker.offsetTop;
    });
  } finally {
    copy.remove();
  }
}

/** Reports whether index is on the editor's first visual line. */
export function onFirstLine(editor: HTMLTextAreaElement, index: number): boolean {
  const [first, at] = lineTops(editor, [0, index]);
  return at === first;
}

/** Reports whether index is on the editor's last visual line. */
export function onLastLine(editor: HTMLTextAreaElement, index: number): boolean {
  const [at, last] = lineTops(editor, [index, editor.value.length]);
  return at === last;
}
