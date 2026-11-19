import { expect, test, type Locator, type Page } from "@playwright/test";

const width = 1280;
const height = 800;
/** How far above the window's bottom edge a panel may end. */
const slack = 10;

test.use({ viewport: { width, height } });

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

async function box(target: Locator) {
  const b = await target.boundingBox();
  if (!b) throw new Error("not laid out");
  return b;
}

/** Shows a chart far wider than the window and waits until it is drawn. */
async function showWideChart(page: Page) {
  await page.evaluate(() =>
    window.__metamong.surface("s1", {
      id: "wide",
      kind: "vega-lite",
      title: "wide",
      payload: {
        width: 3000,
        data: { values: [{ a: "x", b: 1 }] },
        mark: "bar",
        encoding: { x: { field: "a", type: "nominal" }, y: { field: "b", type: "quantitative" } },
      },
      revision: 1,
    }),
  );
  await expect(
    page.locator("metamong-vega-chart svg, metamong-vega-chart canvas").first(),
  ).toBeVisible();
}

test("the agent panel sits to the right of the canvas", async ({ page }) => {
  await open(page, []);
  const canvas = await box(page.locator("metamong-canvas"));
  const panel = await box(page.getByRole("complementary", { name: "에이전트 패널" }));

  expect(panel.x).toBeGreaterThanOrEqual(canvas.x + canvas.width);
});

test("a canvas card wider than the window keeps the agent panel in the window", async ({
  page,
}) => {
  await open(page, []);
  await showWideChart(page);
  const panel = page.getByRole("complementary", { name: "에이전트 패널" });

  await expect
    .poll(async () => (await box(panel)).x + (await box(panel)).width)
    .toBeLessThanOrEqual(width);
  expect((await box(panel)).width).toBeGreaterThanOrEqual(280);
});

test("a canvas card wider than the window stays left of the agent panel", async ({ page }) => {
  await open(page, []);
  await showWideChart(page);
  const card = page.locator("metamong-surface-card");
  const panel = page.getByRole("complementary", { name: "에이전트 패널" });

  await expect
    .poll(async () => (await box(card)).x + (await box(card)).width)
    .toBeLessThanOrEqual(width - (await box(panel)).width);
});

test("the panel button collapses the agent panel and the canvas takes its room", async ({
  page,
}) => {
  await open(page, []);
  const toggle = page.getByRole("button", { name: "에이전트 패널" });
  const panel = page.getByRole("complementary", { name: "에이전트 패널" });
  const before = await box(page.locator("metamong-canvas"));

  await toggle.click();
  await expect(panel).toBeHidden();
  await expect
    .poll(async () => (await box(page.locator("metamong-canvas"))).width)
    .toBeGreaterThan(before.width + 200);

  await toggle.click();
  await expect(panel).toBeVisible();
});

test("Cmd+L collapses and expands the agent panel", async ({ page }) => {
  await open(page, []);
  const panel = page.getByRole("complementary", { name: "에이전트 패널" });

  await page.keyboard.press("Meta+KeyL");
  await expect(panel).toBeHidden();
  await page.keyboard.press("Meta+KeyL");
  await expect(panel).toBeVisible();
});

test("dragging the panel edge resizes the agent panel", async ({ page }) => {
  await open(page, []);
  const panel = page.getByRole("complementary", { name: "에이전트 패널" });
  const edge = await box(page.getByRole("separator", { name: "패널 크기" }));
  const before = await box(panel);

  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x - 150, edge.y + edge.height / 2, { steps: 5 });
  await page.mouse.up();

  await expect.poll(async () => (await box(panel)).width).toBeGreaterThan(before.width + 100);
});

test("the session sidebar sits left of the canvas, below the window drag area", async ({
  page,
}) => {
  await open(page, []);
  const sidebar = await box(page.getByRole("navigation", { name: "세션 목록" }));
  const canvas = await box(page.locator("metamong-canvas"));
  const add = await box(page.getByRole("button", { name: "새 세션" }));

  expect(canvas.x).toBeGreaterThanOrEqual(sidebar.x + sidebar.width);
  expect(add.y).toBeGreaterThanOrEqual(50);
});

test("Cmd+B collapses the session list and the canvas takes its room", async ({ page }) => {
  await open(page, []);
  const sidebar = page.getByRole("navigation", { name: "세션 목록" });
  const before = await box(page.locator("metamong-canvas"));

  await page.keyboard.press("Meta+KeyB");
  await expect(sidebar).toBeHidden();
  await expect
    .poll(async () => (await box(page.locator("metamong-canvas"))).width)
    .toBeGreaterThan(before.width + 100);

  await page.keyboard.press("Meta+KeyB");
  await expect(sidebar).toBeVisible();
});

test("the panel button sits in the title bar and the canvas starts right below it", async ({
  page,
}) => {
  await open(page, []);
  const toggle = await box(page.getByRole("button", { name: "에이전트 패널" }));
  const canvas = await box(page.locator("metamong-canvas"));

  expect(toggle.y + toggle.height).toBeLessThanOrEqual(50);
  expect(canvas.y).toBeLessThan(80);
  await expect(page.getByRole("button", { name: "세션 목록" })).toHaveCount(0);
});

test("a session row shows its close button only on hover", async ({ page }) => {
  await open(page, []);
  const row = page.getByRole("tab").first();
  const close = row.getByRole("button", { name: "세션 닫기" });
  const opacity = () => close.evaluate((b) => getComputedStyle(b).opacity);

  // The middle of the window is on the canvas, away from every session row.
  await page.mouse.move(640, 400);
  await expect.poll(opacity).toBe("0");
  await row.hover();
  await expect.poll(opacity).toBe("1");
});

test("an exited session's row shows its reopen button without hover", async ({ page }) => {
  await open(page, []);
  await page.evaluate(() =>
    window.__metamong.session({
      session_id: "s1",
      title: "새 세션",
      status: "exited",
      warnings: [],
    }),
  );
  const reopen = page.getByRole("tab").first().getByRole("button", { name: "세션 다시 열기" });

  // Off the row, so the button shows without hover.
  await page.mouse.move(640, 400);
  await expect.poll(() => reopen.evaluate((b) => getComputedStyle(b).opacity)).toBe("1");
  await reopen.click();
  await expect.poll(() => page.evaluate(() => window.__metamong.calls.reopened)).toEqual(["s1"]);
});

test("an exited session reopens from the agent panel head with the sidebar collapsed", async ({
  page,
}) => {
  await open(page, []);
  await page.evaluate(() =>
    window.__metamong.session({
      session_id: "s1",
      title: "새 세션",
      status: "exited",
      warnings: [],
    }),
  );
  await page.keyboard.press("Meta+KeyB");
  await expect(page.getByRole("navigation", { name: "세션 목록" })).toBeHidden();

  const panel = page.getByRole("complementary", { name: "에이전트 패널" });
  await panel.getByRole("button", { name: "세션 다시 열기" }).click();
  await expect.poll(() => page.evaluate(() => window.__metamong.calls.reopened)).toEqual(["s1"]);
});

test("an exiting session pops a toast at the top right and stays under the bell", async ({
  page,
}) => {
  await open(page, []);
  await page.evaluate(() =>
    window.__metamong.session({
      session_id: "s1",
      title: "새 세션",
      status: "exited",
      warnings: [],
    }),
  );
  const toast = page.getByRole("status").filter({ hasText: "세션이 종료되었습니다" });
  await expect(toast).toBeVisible();
  const at = await box(toast);
  expect(at.x + at.width).toBeGreaterThan(1280 - 40);
  expect(at.y).toBeLessThan(120);

  await toast.getByRole("button", { name: "알림 숨기기" }).click();
  await expect(toast).toBeHidden();

  await page.getByRole("button", { name: "알림", exact: true }).click();
  const list = page.getByRole("dialog", { name: "알림 목록" });
  await expect(list).toContainText("세션이 종료되었습니다");
  await list.getByRole("button", { name: "확인", exact: true }).click();
  await expect(list).toContainText("알림이 없습니다");
});
