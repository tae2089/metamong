import { expect, test } from "@playwright/test";

test("new sessions open as tabs and closing moves to the neighbour", async ({ page }) => {
  await page.goto("/");
  const tabs = page.getByRole("tab");
  await expect(tabs).toHaveCount(0);

  const add = page.getByRole("button", { name: "새 세션" });
  await add.click();
  await add.click();
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");

  await tabs.nth(1).getByRole("button", { name: "세션 닫기" }).click();
  await expect(tabs).toHaveCount(1);
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
});

test("the terminal shows output, sends input, and reports its size", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "새 세션" }).click();

  // The PTY gets a real size once the terminal is laid out.
  await expect
    .poll(() => page.evaluate(() => window.__metamong.calls.resizes.at(-1)))
    .toMatchObject({ sessionId: "s1", cols: expect.any(Number), rows: expect.any(Number) });
  const size = await page.evaluate(() => window.__metamong.calls.resizes.at(-1));
  expect(size?.cols).toBeGreaterThan(10);
  expect(size?.rows).toBeGreaterThan(2);

  await page.evaluate(() => window.__metamong.output("s1", "hello 메타몽\r\n"));
  await expect(page.locator("metamong-terminal .xterm-rows")).toContainText("hello 메타몽");

  await page.locator("metamong-terminal .xterm").click();
  await page.keyboard.type("ls");
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__metamong.calls.writes
          .filter((w) => w.sessionId === "s1")
          .map((w) => w.data)
          .join(""),
      ),
    )
    .toBe("ls");
});

test("a hidden session keeps its terminal output", async ({ page }) => {
  await page.goto("/");
  const add = page.getByRole("button", { name: "새 세션" });
  await add.click();
  await add.click();

  await page.evaluate(() => window.__metamong.output("s1", "while hidden\r\n"));
  await page.getByRole("tab").first().click();

  await expect(page.locator("metamong-terminal:visible .xterm-rows")).toContainText("while hidden");
});

test("the conversation view shows messages and sends typed text", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "새 세션" }).click();
  await page.getByRole("button", { name: "대화" }).click();

  await page.evaluate(() =>
    window.__metamong.chat("s1", {
      replace: false,
      messages: [
        { id: "a1", role: "assistant", kind: "text", text: "안녕", tool_name: "", is_error: false },
      ],
    }),
  );
  await expect(page.getByText("안녕")).toBeVisible();

  const box = page.getByRole("textbox", { name: "메시지" });
  await box.fill("차트 그려줘");
  await box.press("Enter");
  await expect(box).toHaveValue("");
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([
    { sessionId: "s1", text: "차트 그려줘" },
  ]);
});

test("a conversation view that mounts late shows the earlier messages", async ({ page }) => {
  await page.goto("/");
  // The batch is sent before the session's tab, and so its view, exists.
  await page.evaluate(() =>
    window.__metamong.chat("s1", {
      replace: false,
      messages: [
        { id: "u1", role: "user", kind: "text", text: "이전 질문", tool_name: "", is_error: false },
      ],
    }),
  );
  await page.getByRole("button", { name: "새 세션" }).click();
  await page.getByRole("button", { name: "대화" }).click();

  await expect(page.getByText("이전 질문")).toBeVisible();
});

test("a failed terminal write is shown until a write succeeds", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "새 세션" }).click();
  const alert = page.locator("metamong-terminal").getByRole("alert");

  await page.evaluate(() => window.__metamong.failWrites("pty closed"));
  await page.locator("metamong-terminal .xterm").click();
  await page.keyboard.type("a");
  await expect(alert).toContainText("pty closed");

  await page.evaluate(() => window.__metamong.failWrites(""));
  await page.keyboard.type("b");
  await expect(alert).toHaveCount(0);
});

test("switching views does not resend an unchanged terminal size", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "새 세션" }).click();
  await expect.poll(() => page.evaluate(() => window.__metamong.calls.resizes.length)).toBe(1);

  await page.getByRole("button", { name: "대화" }).click();
  await page.getByRole("button", { name: "터미널" }).click();
  await expect(page.locator("metamong-terminal .xterm")).toBeVisible();
  expect(await page.evaluate(() => window.__metamong.calls.resizes.length)).toBe(1);
});
