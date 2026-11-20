import { expect, test, type Locator } from "@playwright/test";

/**
 * One step of what WebKit sends for the macOS Korean 2-Set input source: it
 * fires no composition events, inserts each new syllable as insertText and
 * rewrites it in place as insertReplacementText; the keyCode 229 keydown comes
 * after its input (xtermjs/xterm.js#6284, captured in Safari 26.2 and WKWebView).
 */
type Step = ["insert" | "replace", string] | ["key", string];

/** Typing 안녕하세요 with the Korean 2-Set input source, without the final Enter. */
const annyeonghaseyo: Step[] = [
  ["insert", "ㅇ"],
  ["key", "ㅇ"],
  ["replace", "아"],
  ["key", "ㅏ"],
  ["replace", "안"],
  ["key", "ㄴ"],
  ["replace", "안"],
  ["insert", "ㄴ"],
  ["key", "ㄴ"],
  ["replace", "녀"],
  ["key", "ㅕ"],
  ["replace", "녕"],
  ["key", "ㅇ"],
  ["replace", "녕"],
  ["insert", "ㅎ"],
  ["key", "ㅎ"],
  ["replace", "하"],
  ["key", "ㅏ"],
  ["replace", "핫"],
  ["key", "ㅅ"],
  ["replace", "하"],
  ["insert", "세"],
  ["key", "ㅔ"],
  ["replace", "셍"],
  ["key", "ㅇ"],
  ["replace", "세"],
  ["insert", "요"],
  ["key", "ㅛ"],
  ["replace", "요"],
];

/**
 * Replays steps on a text field the way WebKit does: the field's value changes
 * first, then the input event goes out.
 */
async function replay(field: Locator, steps: Step[]) {
  await field.evaluate(async (el, list) => {
    const box = el as HTMLTextAreaElement;
    for (const [kind, text] of list) {
      if (kind === "key") {
        const down = new KeyboardEvent("keydown", { key: text, bubbles: true, cancelable: true });
        Object.defineProperty(down, "keyCode", { value: 229 });
        box.dispatchEvent(down);
        // A person types slower than a task turn; handlers deferred to one run first.
        await new Promise((r) => setTimeout(r, 20));
        continue;
      }
      const at = box.selectionStart;
      const from = kind === "replace" ? at - 1 : at;
      box.value = box.value.slice(0, from) + text + box.value.slice(at);
      box.selectionStart = box.selectionEnd = from + text.length;
      const inputType = kind === "insert" ? "insertText" : "insertReplacementText";
      box.dispatchEvent(new InputEvent("input", { data: text, inputType, bubbles: true }));
    }
  }, steps);
}

test("the terminal sends whole Hangul syllables typed with the Korean 2-Set input source", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForFunction(() => window.__metamong !== undefined);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.locator("metamong-terminal .xterm").click();

  await replay(page.locator("metamong-terminal .xterm-helper-textarea"), annyeonghaseyo);
  await page.keyboard.press("Enter");

  await expect
    .poll(() => page.evaluate(() => window.__metamong.calls.writes.map((w) => w.data).join("")))
    .toBe("안녕하세요\r");
});

test("the terminal shows the Hangul syllable being typed at the cursor", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => window.__metamong !== undefined);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.evaluate(() => window.__metamong.output("s1", "line one\r\n$ "));
  await page.locator("metamong-terminal .xterm").click();
  const field = page.locator("metamong-terminal .xterm-helper-textarea");
  const preedit = page.locator("metamong-terminal .preedit");

  // Up to 안, before the next syllable starts.
  await replay(field, annyeonghaseyo.slice(0, 5));
  await expect(preedit).toHaveText("안");
  await expect(preedit).toBeVisible();
  const at = await preedit.boundingBox();
  const cursor = await page.locator("metamong-terminal .xterm-cursor").boundingBox();
  expect(Math.abs((at?.x ?? 0) - (cursor?.x ?? -99))).toBeLessThan(1);
  expect(Math.abs((at?.y ?? 0) - (cursor?.y ?? -99))).toBeLessThan(1);

  await page.keyboard.press("Enter");
  await expect(preedit).toBeHidden();
});

test("the Hangul syllable being typed follows the cursor when output moves it", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForFunction(() => window.__metamong !== undefined);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.locator("metamong-terminal .xterm").click();
  const preedit = page.locator("metamong-terminal .preedit");

  await replay(
    page.locator("metamong-terminal .xterm-helper-textarea"),
    annyeonghaseyo.slice(0, 5),
  );
  await expect(preedit).toHaveText("안");
  await page.evaluate(() => window.__metamong.output("s1", "line one\r\n$ "));

  await expect
    .poll(async () => {
      const at = await preedit.boundingBox();
      const cursor = await page.locator("metamong-terminal .xterm-cursor").boundingBox();
      return (
        Math.abs((at?.x ?? 0) - (cursor?.x ?? -99)) + Math.abs((at?.y ?? 0) - (cursor?.y ?? -99))
      );
    })
    .toBeLessThan(1);
});
