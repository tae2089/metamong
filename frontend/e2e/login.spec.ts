import { expect, test } from "@playwright/test";
import { waitForApp } from "./app";

test("logs in to Claude from the login card, then starts a session", async ({ page }) => {
  await page.goto("/?logged-out=1");
  await waitForApp(page);

  await expect(page.getByRole("button", { name: "Claude에 로그인" })).toBeVisible();
  await expect(page.getByText("열린 세션이 없습니다.")).toHaveCount(0);
  await page.getByRole("button", { name: "Claude에 로그인" }).click();
  await expect(page.getByText("브라우저에서 로그인을 마쳐 주세요.")).toBeVisible();
  await page.getByRole("button", { name: "로그인 페이지 열기" }).click();
  await page.getByRole("textbox", { name: "로그인 코드" }).fill("  e2e-code ");
  await page.getByRole("button", { name: "코드 보내기" }).click();

  await expect(page.locator("metamong-login")).toHaveCount(0);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await expect(page.getByRole("tab")).toHaveCount(1);
  const calls = await page.evaluate(() => window.__metamong.calls);
  expect(calls.login).toEqual(["start", "code e2e-code"]);
  expect(calls.opened).toEqual(["https://claude.com/cai/oauth/authorize?state=e2e"]);
});

test("offers a retry after a refused login code", async ({ page }) => {
  await page.goto("/?logged-out=1");
  await waitForApp(page);

  await page.getByRole("button", { name: "Claude에 로그인" }).click();
  await page.getByRole("textbox", { name: "로그인 코드" }).fill("rejected");
  await page.getByRole("button", { name: "코드 보내기" }).click();

  await expect(page.getByText("로그인을 마치지 못했습니다.")).toBeVisible();
  await page.getByRole("button", { name: "다시 시도" }).click();
  await expect(page.getByRole("textbox", { name: "로그인 코드" })).toBeVisible();
});
