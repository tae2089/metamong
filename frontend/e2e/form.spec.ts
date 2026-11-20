import { expect, test, type Page } from "@playwright/test";

const CATALOG = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";

/** Draws a request_input form like the Go side: input is waiting. */
async function drawForm(page: Page, revision = 1) {
  await page.evaluate(
    ([catalogId, revision]) =>
      window.__metamong.surface("s1", {
        id: "deploy",
        kind: "a2ui",
        title: "Deploy",
        revision,
        input: "waiting",
        payload: [
          {
            version: "1.0",
            createSurface: {
              surfaceId: "deploy",
              catalogId,
              components: [
                { id: "root", component: "Column", children: ["name", "send"] },
                {
                  id: "name",
                  component: "TextField",
                  label: "Service",
                  value: { "@path": "/name" },
                },
                {
                  id: "send",
                  component: "Button",
                  child: "sendLabel",
                  action: { event: { name: "submit", context: { name: { "@path": "/name" } } } },
                },
                { id: "sendLabel", component: "Text", text: "Deploy now" },
              ],
            },
          },
        ],
      }),
    [CATALOG, revision] as const,
  );
}

function card(page: Page) {
  return page.locator("metamong-surface-card");
}

/** The user can no longer type into the form. */
async function expectReadOnly(page: Page) {
  const input = card(page).locator("input");
  const before = await input.inputValue();
  await input.click({ force: true });
  await page.keyboard.type("x");
  await expect(input).toHaveValue(before);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => window.__metamong !== undefined);
  await page.getByRole("button", { name: "새 세션" }).first().click();
});

test("a submitted form sends the typed values and becomes read-only", async ({ page }) => {
  await drawForm(page);

  await card(page).locator("input").fill("api");
  await card(page).getByRole("button", { name: "Deploy now" }).click();

  await expect(card(page)).toContainText("제출됨");
  await expectReadOnly(page);
  await expect(card(page).getByRole("button", { name: "취소" })).toHaveCount(0);
  const submits = await page.evaluate(() => window.__metamong.calls.submits);
  expect(submits).toEqual([
    { sessionId: "s1", surfaceId: "deploy", revision: 1, values: { name: "api" } },
  ]);
});

test("the cancel button cancels a waiting form", async ({ page }) => {
  await drawForm(page);

  await card(page).getByRole("button", { name: "취소" }).click();

  await expect(card(page)).toContainText("취소됨");
  const cancels = await page.evaluate(() => window.__metamong.calls.cancels);
  expect(cancels).toEqual([{ sessionId: "s1", surfaceId: "deploy", revision: 1 }]);
});

test("a form that timed out is read-only and sends nothing", async ({ page }) => {
  await drawForm(page);

  await page.evaluate(() => window.__metamong.inputClosed("s1", "deploy", 1, "timeout"));

  await expect(card(page)).toContainText("시간 초과");
  await expectReadOnly(page);
  await card(page).getByRole("button", { name: "Deploy now" }).click({ force: true });
  expect(await page.evaluate(() => window.__metamong.calls.submits)).toEqual([]);
});

test("a rejected submit unlocks the form so it can be sent again", async ({ page }) => {
  await drawForm(page);
  await page.evaluate(() => window.__metamong.rejectForms(true));

  await card(page).locator("input").fill("api");
  await card(page).getByRole("button", { name: "Deploy now" }).click();

  await expect(card(page).getByRole("alert")).toContainText("받아들여지지 않았습니다");
  await page.evaluate(() => window.__metamong.rejectForms(false));
  await card(page).getByRole("button", { name: "Deploy now" }).click();
  await expect(card(page)).toContainText("제출됨");
  expect(await page.evaluate(() => window.__metamong.calls.submits)).toHaveLength(2);
});
