/** Hangul jamo, compatibility jamo and syllables. */
const hangul = /^[ᄀ-ᇿ㄰-㆏가-힣]+$/;

/** Keys that are held while typing a syllable and so do not end it. */
const modifiers = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);

/**
 * Sends whole Hangul syllables from an xterm.js terminal inside root.
 *
 * WebKit fires no composition events for the macOS Korean input sources. It
 * inserts each new syllable as insertText and rewrites it in place as
 * insertReplacementText, which xterm.js 6 drops: typing 안녕 sends ㅇㄴ
 * (xtermjs/xterm.js#6284). This holds the syllable being typed and passes it to
 * send once it is done: when the next text is inserted, a key other than a
 * modifier or an IME key (keyCode 229) is pressed, text is pasted, or the
 * focus leaves.
 * Input that comes with composition events is left to xterm.js.
 *
 * While a syllable is held, show gets it so the view can draw it at the
 * cursor; show gets undefined once nothing is held.
 *
 * Returns a function that removes the listeners.
 */
export function composeHangul(
  root: HTMLElement,
  { send, show }: { send: (text: string) => void; show: (text: string | undefined) => void },
): () => void {
  let syllable: string | undefined;
  const hold = (text: string | undefined) => {
    syllable = text;
    show(text);
  };
  const flush = () => {
    if (syllable === undefined) return;
    const text = syllable;
    hold(undefined);
    send(text);
  };

  // Capture listeners on root run before xterm.js's own on its textarea.
  const onInput = (e: Event) => {
    if (!(e instanceof InputEvent) || e.isComposing) return;
    if (e.inputType === "insertText") {
      flush();
      if (!e.data || !hangul.test(e.data)) return;
      hold(e.data);
    } else if (syllable !== undefined && e.inputType === "insertReplacementText" && e.data) {
      hold(e.data);
    } else if (syllable !== undefined && e.inputType === "deleteContentBackward") {
      // The IME took back the whole syllable; nothing was sent for it.
      hold(undefined);
    } else {
      return;
    }
    e.stopPropagation();
  };
  const onKeydown = (e: KeyboardEvent) => {
    if (e.keyCode === 229 || modifiers.has(e.key)) return;
    flush();
  };

  root.addEventListener("input", onInput, true);
  root.addEventListener("keydown", onKeydown, true);
  root.addEventListener("focusout", flush, true);
  // xterm.js sends pasted text from the paste event, not from input.
  root.addEventListener("paste", flush, true);
  return () => {
    root.removeEventListener("input", onInput, true);
    root.removeEventListener("keydown", onKeydown, true);
    root.removeEventListener("focusout", flush, true);
    root.removeEventListener("paste", flush, true);
  };
}
