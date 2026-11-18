import { expect, test, type Page } from "@playwright/test";

const bars = (values: { a: string; b: number }[]) => ({
  data: { values },
  mark: "bar",
  encoding: {
    x: { field: "a", type: "nominal" },
    y: { field: "b", type: "quantitative" },
  },
});

async function draw(page: Page, id: string, payload: unknown, revision: number) {
  await page.evaluate(
    ([id, payload, revision]) =>
      window.__metamong.surface("s1", {
        id: id as string,
        kind: "vega-lite",
        title: id as string,
        payload,
        revision: revision as number,
      }),
    [id, payload, revision] as const,
  );
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "새 세션" }).click();
});

test("a Vega-Lite surface draws a chart and redraws on update", async ({ page }) => {
  const card = page.locator("metamong-surface-card");

  await draw(
    page,
    "sales",
    bars([
      { a: "x", b: 1 },
      { a: "y", b: 2 },
      { a: "z", b: 3 },
    ]),
    1,
  );
  await expect(card.locator(".mark-rect path")).toHaveCount(3);

  await draw(
    page,
    "sales",
    bars([
      { a: "x", b: 5 },
      { a: "y", b: 1 },
    ]),
    2,
  );
  await expect(card.locator(".mark-rect path")).toHaveCount(2);
  await expect(card.getByRole("alert")).toHaveCount(0);
});

test("a spec with an external URL is refused and nothing is fetched", async ({ page }) => {
  const origin = new URL(page.url()).origin;
  const external: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).origin !== origin) external.push(r.url());
  });

  await draw(page, "bad", { ...bars([]), data: { url: "https://example.com/d.csv" } }, 1);
  await draw(page, "good", bars([{ a: "x", b: 1 }]), 2);

  const cards = page.locator("metamong-surface-card");
  await expect(cards.nth(0).getByRole("alert")).toContainText("URL");
  await expect(cards.nth(1).locator(".mark-rect path")).toHaveCount(1);
  expect(external).toEqual([]);
});

test("a broken spec shows an error in its own card only", async ({ page }) => {
  await draw(page, "broken", { mark: "no-such-mark" }, 1);
  await draw(page, "good", bars([{ a: "x", b: 1 }]), 2);

  const cards = page.locator("metamong-surface-card");
  await expect(cards.nth(0).getByRole("alert")).toBeVisible();
  await expect(cards.nth(1).locator(".mark-rect path")).toHaveCount(1);
  await expect(cards.nth(1).getByRole("alert")).toHaveCount(0);
});

test("usermeta cannot turn on the export menu", async ({ page }) => {
  await draw(
    page,
    "meta",
    { ...bars([{ a: "x", b: 1 }]), usermeta: { embedOptions: { actions: true } } },
    1,
  );

  const card = page.locator("metamong-surface-card");
  await expect(card.locator(".mark-rect path")).toHaveCount(1);
  await expect(card.locator(".vega-actions")).toHaveCount(0);
});

test("an A2UI surface says it is not drawn yet", async ({ page }) => {
  await page.evaluate(() =>
    window.__metamong.surface("s1", {
      id: "f",
      kind: "a2ui",
      title: "Form",
      payload: [],
      revision: 1,
    }),
  );
  await expect(page.locator("metamong-surface-card")).toContainText(
    "A2UI 화면은 아직 그리지 않습니다",
  );
});
