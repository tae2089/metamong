import { expect, test, type Locator, type Page } from "@playwright/test";

const height = 800;
/** How far above the window's bottom edge a panel may end. */
const slack = 10;

test.use({ viewport: { width: 1280, height } });

async function bottom(target: Locator): Promise<number> {
  const box = await target.boundingBox();
  if (!box) throw new Error("not laid out");
  return box.y + box.height;
}

async function open(page: Page, warnings: string[]) {
  await page.goto("/");
  await page.evaluate(
    (w) =>
      window.__metamong.session({
        session_id: "s1",
        title: "새 세션",
        status: "idle",
        warnings: w,
      }),
    warnings,
  );
}

for (const [name, warnings] of [
  ["without", []],
  ["with", ["CLAUDE.md"]],
] as const) {
  test(`the session panels fill the window height ${name} a warning`, async ({ page }) => {
    await open(page, [...warnings]);

    await expect
      .poll(() => bottom(page.locator("metamong-terminal")))
      .toBeGreaterThan(height - slack);
    await expect
      .poll(() => bottom(page.locator("metamong-canvas")))
      .toBeGreaterThan(height - slack);
  });

  test(`the message box sits at the bottom ${name} a warning`, async ({ page }) => {
    await open(page, [...warnings]);
    await page.getByRole("button", { name: "대화" }).click();

    const box = page.getByRole("textbox", { name: "메시지" });
    await expect.poll(() => bottom(box)).toBeGreaterThan(height - slack - 20);
  });
}
