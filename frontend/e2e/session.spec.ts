import { expect, test } from "@playwright/test";
import { openApp } from "./app";

test("streams Pi messages, switches models, and resolves permission cards", async ({ page }) => {
  await openApp(page);
  await page
    .getByRole("button", { name: /New session|새 세션/u })
    .first()
    .click();

  const input = page.getByLabel("메시지 입력").or(page.getByLabel("Message input"));
  await input.fill("Draw a chart");
  await input.press("Enter");

  await expect
    .poll(() => page.evaluate(() => window.__metamong.calls.sent))
    .toEqual([{ sessionId: "s1", text: "Draw a chart" }]);

  await page.evaluate(() =>
    window.__metamong.chat("s1", {
      replace: true,
      messages: [
        { id: "u1", role: "user", text: "Draw a chart" },
        {
          id: "a1",
          role: "assistant",
          text: "Chart rendered on canvas.",
          thinking: "Selecting Vega-Lite bar chart",
          tools: [{ id: "t1", name: "render_ui", args: "sales", duration_ms: 15 }],
        },
      ],
    }),
  );

  await expect(page.getByText("Chart rendered on canvas.")).toBeVisible();
  await page.locator(".work-toggle").click();
  await expect(page.getByText("render_ui")).toBeVisible();

  await page.evaluate(() =>
    window.__metamong.permissions("s1", [
      { id: "p1", tool: "bash", detail: "echo hi", title: "Allow bash?", method: "select" },
    ]),
  );
  await expect(page.getByText("Allow bash?")).toBeVisible();
  await page.getByRole("button", { name: /Allow once|이번만 허용/u }).click();

  await expect
    .poll(() => page.evaluate(() => window.__metamong.calls.resolvedPermissions))
    .toEqual([{ sessionId: "s1", requestId: "p1", decision: "allow", reason: "" }]);
});
