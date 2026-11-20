import { expect, test, type Page } from "@playwright/test";

const CATALOG = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";

async function draw(page: Page, components: unknown[]) {
  await page.evaluate(
    ([catalogId, components]) =>
      window.__metamong.surface("s1", {
        id: "form",
        kind: "a2ui",
        title: "Form",
        payload: [{ version: "1.0", createSurface: { surfaceId: "form", catalogId, components } }],
        revision: 1,
      }),
    [CATALOG, components] as const,
  );
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => window.__metamong !== undefined);
  await page.getByRole("button", { name: "새 세션" }).first().click();
});

test("an A2UI surface draws its components", async ({ page }) => {
  await draw(page, [
    { id: "root", component: "Column", children: ["title"] },
    { id: "title", component: "Text", text: "Hello from A2UI" },
  ]);

  await expect(page.locator("metamong-surface-card")).toContainText("Hello from A2UI");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("an A2UI surface that asks for an image shows an error instead", async ({ page }) => {
  await draw(page, [{ id: "root", component: "Image", url: "https://example.com/a.png" }]);

  await expect(page.getByRole("alert")).toContainText("Image");
  await expect(page.locator("metamong-surface-card img")).toHaveCount(0);
});
