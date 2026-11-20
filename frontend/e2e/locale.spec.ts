import { expect, test } from "@playwright/test";

// spec §4.14: the UI follows the system language, and English is used when
// it is not Korean.
test.use({ locale: "en-US" });

test("shows the UI in English when the system language is English", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => window.__metamong !== undefined);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.getByRole("button", { name: "New session" }).first().click();
  await expect(page.getByRole("button", { name: "Terminal" })).toBeVisible();
});
