import { expect, test } from "@playwright/test";

test("a rendered surface appears and updates in place", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("No surfaces yet.")).toBeVisible();

  await page.evaluate(() => {
    window.__metamong.emit({
      id: "chart",
      kind: "vega-lite",
      title: "Sales",
      payload: {},
      revision: 1,
    });
    window.__metamong.emit({ id: "form", kind: "a2ui", title: "Survey", payload: {}, revision: 2 });
    window.__metamong.emit({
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
