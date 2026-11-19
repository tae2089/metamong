import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { composeHangul } from "./hangul";

let root: HTMLElement;
let field: HTMLTextAreaElement;
/** What reached xterm.js's own input listener on the textarea. */
let passed: string[];
let sent: string[];
/** The last syllable shown as being typed; undefined once none is. */
let shown: string | undefined;
let stop: () => void;

function input(inputType: string, data: string | null, isComposing = false) {
  field.dispatchEvent(new InputEvent("input", { inputType, data, isComposing, bubbles: true }));
}

function key(name: string, keyCode: number) {
  const e = new KeyboardEvent("keydown", { key: name, bubbles: true });
  Object.defineProperty(e, "keyCode", { value: keyCode });
  field.dispatchEvent(e);
}

describe("composeHangul", () => {
  beforeEach(() => {
    root = document.createElement("div");
    field = document.createElement("textarea");
    root.append(field);
    document.body.append(root);
    passed = [];
    sent = [];
    shown = undefined;
    field.addEventListener("input", (e) => passed.push((e as InputEvent).data ?? ""));
    stop = composeHangul(root, {
      send: (text) => sent.push(text),
      show: (text) => (shown = text),
    });
  });

  afterEach(() => {
    stop();
    document.body.replaceChildren();
  });

  it("sends a syllable once the next one starts and holds it from xterm.js", () => {
    input("insertText", "ㅇ");
    key("ㅇ", 229);
    input("insertReplacementText", "아");
    input("insertReplacementText", "안");
    input("insertText", "ㄴ");

    expect(sent).toEqual(["안"]);
    expect(passed).toEqual([]);
  });

  it("sends the syllable before a key that ends it", () => {
    input("insertText", "요");
    key("Enter", 13);

    expect(sent).toEqual(["요"]);
  });

  it("keeps the syllable while a modifier is held", () => {
    input("insertText", "ㅎ");
    key("Shift", 16);
    input("insertReplacementText", "했");

    expect(sent).toEqual([]);
  });

  it("sends the syllable when the focus leaves", () => {
    input("insertText", "가");
    field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));

    expect(sent).toEqual(["가"]);
  });

  it("sends nothing for a syllable the IME takes back", () => {
    input("insertText", "ㄱ");
    input("deleteContentBackward", null);
    key("Enter", 13);

    expect(sent).toEqual([]);
  });

  it("sends the syllable before other text and leaves that text to xterm.js", () => {
    input("insertText", "다");
    input("insertText", ".");

    expect(sent).toEqual(["다"]);
    expect(passed).toEqual(["."]);
  });

  it("leaves input with composition events to xterm.js", () => {
    input("insertText", "안", true);

    expect(sent).toEqual([]);
    expect(passed).toEqual(["안"]);
  });

  it("stops holding syllables once removed", () => {
    stop();
    input("insertText", "안");

    expect(passed).toEqual(["안"]);
  });

  it("shows the syllable while it is typed", () => {
    input("insertText", "ㅇ");
    key("ㅇ", 229);
    input("insertReplacementText", "아");

    expect(shown).toBe("아");
  });

  it("shows nothing once the syllable is sent", () => {
    input("insertText", "요");
    key("Enter", 13);

    expect(shown).toBeUndefined();
  });

  it("shows nothing once the IME takes the syllable back", () => {
    input("insertText", "ㄱ");
    input("deleteContentBackward", null);

    expect(shown).toBeUndefined();
  });

  it("shows the next syllable once one is sent for the next", () => {
    input("insertText", "안");
    input("insertText", "ㄴ");

    expect(shown).toBe("ㄴ");
  });

  it("sends the syllable before pasted text", () => {
    input("insertText", "하");
    field.dispatchEvent(new Event("paste", { bubbles: true }));

    expect(sent).toEqual(["하"]);
  });

  it("leaves edits to xterm.js while no syllable is held", () => {
    input("insertReplacementText", "a");
    input("deleteContentBackward", null);

    expect(sent).toEqual([]);
    expect(passed).toEqual(["a", ""]);
  });

  it("sends the syllable typed with a modifier held once it ends", () => {
    input("insertText", "ㅎ");
    key("Shift", 16);
    input("insertReplacementText", "했");
    key("Enter", 13);

    expect(sent).toEqual(["했"]);
  });
});
