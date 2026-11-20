import { expect, test } from "@playwright/test";
import { openApp } from "./app";

// spec §4.14: the UI follows the system language, and English is used when
// it is not Korean.
test.use({ locale: "en-US" });

test("shows the UI in English when the system language is English", async ({ page }) => {
  await openApp(page);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.getByRole("button", { name: "New session" }).first().click();
  await expect(page.getByRole("button", { name: "Terminal" })).toBeVisible();
});
