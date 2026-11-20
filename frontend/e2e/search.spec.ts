import { expect, test, type Page } from "@playwright/test";

/** Reports each CSS highlight on the page as name, size and the texts it marks. */
function highlights(page: Page) {
  return page.evaluate(() =>
    [...CSS.highlights.entries()]
      .map(([name, highlight]) => ({
        name,
        texts: [...highlight].map((range) => range.toString()),
      }))
      .filter((entry) => entry.texts.length > 0),
  );
}

async function openSession(page: Page) {
  await page.goto("/");
  await page.waitForFunction(() => window.__metamong !== undefined);
  await page.getByRole("button", { name: "새 세션" }).first().click();
}

test("Cmd+F searches the conversation, highlights matches, and Esc closes it", async ({ page }) => {
  await openSession(page);
  await page.getByRole("button", { name: "대화" }).click();
  await page.evaluate(() =>
    window.__metamong.chat("s1", {
      replace: false,
      messages: [
        {
          id: "u1",
          role: "user",
          kind: "text",
          text: "사과 주세요",
          tool_name: "",
          is_error: false,
        },
        {
          id: "a1",
          role: "assistant",
          kind: "text",
          text: "사과 두 개와 **사과** 하나",
          tool_name: "",
          is_error: false,
        },
      ],
    }),
  );
  await expect(page.getByText("사과 주세요")).toBeVisible();

  await page.keyboard.press("Meta+f");
  const bar = page.getByRole("search", { name: "대화 검색" });
  const input = bar.getByRole("searchbox", { name: "대화 검색어" });
  await expect(input).toBeFocused();

  await input.fill("사과");
  await expect(bar.getByRole("status")).toHaveText("1 / 3");
  await expect.poll(async () => (await highlights(page)).flatMap((h) => h.texts).length).toBe(4); // three matches plus the current one
  const current = (await highlights(page)).find((h) => h.name.endsWith("-current"));
  expect(current?.texts).toEqual(["사과"]);

  await input.press("Enter");
  await expect(bar.getByRole("status")).toHaveText("2 / 3");
  await input.press("Shift+Enter");
  await expect(bar.getByRole("status")).toHaveText("1 / 3");
  await bar.getByRole("button", { name: "다음 결과" }).click();
  await expect(bar.getByRole("status")).toHaveText("2 / 3");

  // A second Cmd+F keeps the bar and selects the query for retyping.
  await page.getByRole("textbox", { name: "메시지" }).focus();
  await page.keyboard.press("Meta+f");
  await expect(input).toBeFocused();
  expect(
    await input.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd]),
  ).toEqual([0, 2]);

  await input.fill("배");
  await expect(bar.getByRole("status")).toHaveText("결과 없음");
  await expect.poll(() => highlights(page)).toEqual([]);

  await input.fill("사과");
  await input.press("Escape");
  await expect(bar).toBeHidden();
  await expect.poll(() => highlights(page)).toEqual([]);
  await expect(page.getByRole("textbox", { name: "메시지" })).toBeFocused();
});

test("Cmd+F searches the terminal output and Esc returns to the terminal", async ({ page }) => {
  await openSession(page);
  await page.evaluate(() => window.__metamong.output("s1", "alpha beta alpha\r\nalpha\r\n"));
  await expect(page.locator("metamong-terminal .xterm-rows")).toContainText("alpha beta");

  await page.locator("metamong-terminal .xterm").click();
  await page.keyboard.press("Meta+f");
  const bar = page.getByRole("search", { name: "터미널 검색" });
  const input = bar.getByRole("searchbox", { name: "터미널 검색어" });
  await expect(input).toBeFocused();

  await input.fill("alpha");
  await expect(bar.getByRole("status")).toHaveText(/^[123] \/ 3$/);
  await expect(page.locator("metamong-terminal .xterm-find-result-decoration")).not.toHaveCount(0);
  const first = await bar.getByRole("status").textContent();
  await input.press("Enter");
  await expect(bar.getByRole("status")).not.toHaveText(first ?? "");

  await input.press("Escape");
  await expect(bar).toBeHidden();
  await expect(page.locator("metamong-terminal .xterm-find-result-decoration")).toHaveCount(0);
  await expect(page.locator("metamong-terminal .xterm-helper-textarea")).toBeFocused();
  // Typing after closing goes to Claude, not the search box.
  await page.keyboard.type("x");
  await expect
    .poll(() => page.evaluate(() => window.__metamong.calls.writes.map((w) => w.data).join("")))
    .toBe("x");
});

test("Cmd+F opens a closed agent panel before searching", async ({ page }) => {
  await openSession(page);
  await page.keyboard.press("Meta+l");
  await expect(page.getByRole("complementary", { name: "에이전트 패널" })).toBeHidden();

  await page.keyboard.press("Meta+f");
  await expect(page.getByRole("complementary", { name: "에이전트 패널" })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "터미널 검색어" })).toBeFocused();
});
