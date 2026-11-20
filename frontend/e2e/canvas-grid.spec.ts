import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Surface } from "./fake-wails";

test.use({ viewport: { width: 1600, height: 900 } });

function chart(id: string, layout?: Surface["layout"]): Surface {
  return { id, kind: "a2ui", title: id, payload: {}, revision: 1, layout };
}

async function open(page: Page, surfaces: Surface[]) {
  await page.goto("/");
  await page.waitForFunction(() => window.__metamong !== undefined);
  await page.evaluate((list) => {
    const m = window.__metamong;
    m.session({ session_id: "s1", title: "새 세션", status: "idle", warnings: [] });
    for (const s of list) m.surface("s1", s);
  }, surfaces);
  await expect(page.locator("metamong-surface-card")).toHaveCount(surfaces.length);
}

async function box(target: Locator) {
  const b = await target.boundingBox();
  if (!b) throw new Error("not laid out");
  return b;
}

function card(page: Page, title: string): Locator {
  return page.locator("metamong-surface-card").filter({ hasText: title });
}

/** Presses at the center of from, moves by (dx, dy) px in steps, and releases. */
async function drag(page: Page, from: Locator, dx: number, dy: number) {
  const b = await box(from);
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
}

const sideBySide = [
  chart("left", { x: 0, y: 0, w: 6, h: 6 }),
  chart("right", { x: 6, y: 0, w: 6, h: 6 }),
];

test("cards with a layout sit side by side", async ({ page }) => {
  await open(page, sideBySide);

  const l = await box(card(page, "left"));
  const r = await box(card(page, "right"));
  expect(r.y).toBeCloseTo(l.y, 0);
  expect(r.x).toBeGreaterThan(l.x + l.width);
  expect(r.height).toBeCloseTo(6 * 40 + 5 * 12, 0);
});

test("dragging a card by its title pushes the card it lands on down", async ({ page }) => {
  await open(page, sideBySide);
  const r0 = await box(card(page, "right"));

  await drag(page, card(page, "left").locator("h2"), r0.x - (await box(card(page, "left"))).x, 0);

  await expect.poll(async () => (await box(card(page, "left"))).x).toBeCloseTo(r0.x, 0);
  const l = await box(card(page, "left"));
  const r = await box(card(page, "right"));
  expect(r.x).toBeCloseTo(l.x, 0);
  expect(r.y).toBeGreaterThan(l.y + l.height);
});

test("the corner handle resizes a card by grid cells", async ({ page }) => {
  await open(page, [chart("one", { x: 0, y: 0, w: 4, h: 4 })]);
  const before = await box(card(page, "one"));

  await drag(page, card(page, "one").getByLabel("카드 크기"), before.width / 2, 2 * 52);

  await expect
    .poll(async () => (await box(card(page, "one"))).height)
    .toBeCloseTo(6 * 40 + 5 * 12, 0);
  expect((await box(card(page, "one"))).width).toBeGreaterThan(before.width * 1.4);
});

test("a layout the user set survives a reload", async ({ page }) => {
  await open(page, sideBySide);
  const r0 = await box(card(page, "right"));
  await drag(page, card(page, "left").locator("h2"), r0.x - (await box(card(page, "left"))).x, 0);
  await expect.poll(async () => (await box(card(page, "left"))).x).toBeCloseTo(r0.x, 0);

  await open(page, sideBySide);

  await expect.poll(async () => (await box(card(page, "left"))).x).toBeCloseTo(r0.x, 0);
  expect((await box(card(page, "right"))).y).toBeGreaterThan((await box(card(page, "left"))).y);
});

test("a narrow canvas stacks cards and offers no resize", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await open(page, sideBySide);

  await expect
    .poll(async () => (await box(card(page, "right"))).y)
    .toBeGreaterThan((await box(card(page, "left"))).y);
  expect((await box(card(page, "right"))).x).toBeCloseTo((await box(card(page, "left"))).x, 0);
  await expect(page.getByLabel("카드 크기")).toHaveCount(0);
});
