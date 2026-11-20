import type { Page } from "@playwright/test";

/** Waits until the page has loaded the fake Wails runtime. */
export async function waitForApp(page: Page) {
  await page.waitForFunction(() => window.__metamong !== undefined);
}

/** Opens the app and waits for the fake Wails runtime. */
export async function openApp(page: Page) {
  await page.goto("/");
  await waitForApp(page);
}
