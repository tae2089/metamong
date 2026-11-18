import { expect, test } from "@playwright/test";

test("a rendered surface appears and updates in place", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "새 세션" }).click();
  await expect(page.getByText("No surfaces yet.")).toBeVisible();

  await page.evaluate(() => {
    const m = window.__metamong;
    m.surface("s1", { id: "chart", kind: "vega-lite", title: "Sales", payload: {}, revision: 1 });
    m.surface("s1", { id: "form", kind: "a2ui", title: "Survey", payload: {}, revision: 2 });
    m.surface("s1", {
      id: "chart",
      kind: "vega-lite",
      title: "Sales v2",
      payload: {},
      revision: 3,
    });
  });

  const cards = page.locator("metamong-surface-card");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText("Sales v2");
  await expect(cards.nth(1)).toContainText("Survey");
});

test("each session tab has its own canvas", async ({ page }) => {
  await page.goto("/");
  const add = page.getByRole("button", { name: "새 세션" });
  await add.click();
  await add.click();

  await page.evaluate(() => {
    window.__metamong.surface("s1", {
      id: "c",
      kind: "a2ui",
      title: "First only",
      payload: {},
      revision: 1,
    });
  });

  const visibleCards = page.locator("metamong-surface-card:visible");
  await expect(visibleCards).toHaveCount(0);
  await page.getByRole("tab").first().click();
  await expect(visibleCards).toHaveCount(1);
  await expect(visibleCards.first()).toContainText("First only");
});
