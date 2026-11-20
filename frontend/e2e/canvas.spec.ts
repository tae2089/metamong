import { expect, test } from "@playwright/test";

test("live canvas send checks the terminal even when the session status is done", async ({
  page,
}) => {
  await page.goto("/?canvas-live-send=1");
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.evaluate(() => {
    window.__metamong.surface("s1", {
      id: "orders",
      kind: "a2ui",
      revision: 1,
      payload: [
        {
          version: "1.0",
          createSurface: {
            surfaceId: "orders",
            catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
            components: [
              {
                id: "root",
                component: "Button",
                child: "label",
                action: {
                  event: {
                    name: "metamong_agent",
                    context: { action: "explain_order", arguments: {} },
                  },
                },
              },
              { id: "label", component: "Text", text: "주문 설명" },
            ],
          },
        },
      ],
    });
  });
  const ask = page.getByRole("button", { name: "주문 설명" });
  const outputPrompt = () =>
    page.evaluate(() =>
      window.__metamong.output(
        "s1",
        "\x1b[2J\x1b[H\x1b[?2004h────────────\r\n❯ \r\n────────────\x1b[2;3H",
      ),
    );
  await page.evaluate(() =>
    window.__metamong.session({ session_id: "s1", title: "새 세션", status: "done", warnings: [] }),
  );
  await outputPrompt();
  await page.evaluate(() =>
    window.__metamong.output("s1", "\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes"),
  );
  const permissionPrompt = page.getByText("Do you want to proceed?", { exact: true });
  await expect(permissionPrompt).toBeVisible();
  await ask.click();
  await expect(page.getByText("Claude 일반 입력창을 확인할 수 없습니다.")).toBeVisible();
  await expect(permissionPrompt).toBeVisible();
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([]);
  expect(await page.evaluate(() => window.__metamong.calls.writes)).toEqual([]);
  await page.evaluate(() => {
    window.__metamong.output(
      "s1",
      "\x1b[2J\x1b[H\x1b[?2004h──────────── Confirm\r\n❯ \r\n────────────\x1b[2;3H",
    );
  });
  await expect(page.getByText("──────────── Confirm", { exact: true })).toBeVisible();
  // Pass the terminal's redraw quiet period before checking this lookalike.
  await page.waitForTimeout(150);
  await ask.click();
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([]);
  await outputPrompt();
  await expect(page.getByText("❯", { exact: true })).toBeVisible();
  const beforeResize = await page.evaluate(() => window.__metamong.calls.resizes.length);
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("Missing viewport size");
  await page.setViewportSize({ ...viewport, height: viewport.height + 120 });
  await expect
    .poll(() => page.evaluate(() => window.__metamong.calls.resizes.length))
    .toBeGreaterThan(beforeResize);
  await page.waitForTimeout(150);
  await ask.click();
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([]);
  await page.getByRole("button", { name: "대화" }).click();
  await expect(page.getByRole("button", { name: "대화", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.evaluate(() =>
    window.__metamong.session({
      session_id: "s1",
      title: "새 세션",
      status: "working",
      warnings: [],
    }),
  );
  await outputPrompt();
  await ask.click();
  await expect(page.getByRole("alert")).toHaveText("Agent가 작업 중입니다");
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([]);
  await page.evaluate(() =>
    window.__metamong.session({ session_id: "s1", title: "새 세션", status: "done", warnings: [] }),
  );
  await outputPrompt();
  // Recreate the WebView's terminal without restarting its Claude session.
  await page.locator("metamong-terminal").evaluate((terminal) => {
    const parent = terminal.parentNode;
    if (!parent) throw new Error("Missing terminal container");
    terminal.remove();
    parent.prepend(terminal);
  });
  await expect(async () => {
    await ask.click();
    expect(await page.evaluate(() => window.__metamong.calls.sent)).toHaveLength(1);
  }).toPass();
  await expect(page.getByText("Claude가 요청을 받았습니다.")).toHaveCount(0);
  const receipt = await page.evaluate(() => window.__metamong.calls.lastReceiptId);
  expect(receipt).toBeTruthy();
  const reportReceipt = (receivedId?: string) =>
    page.evaluate(
      (received_prompt_id) =>
        window.__metamong.session({
          session_id: "s1",
          title: "새 세션",
          status: "working",
          warnings: [],
          received_prompt_id,
        }),
      receivedId,
    );
  await reportReceipt("another-message");
  await expect(page.getByText("Claude 요청 수신 확인 중…")).toBeVisible();
  await expect(ask).toHaveAccessibleDescription(/수신 확인 중/u);
  await expect(page.getByText("Claude가 요청을 받았습니다.")).toHaveCount(0);
  await reportReceipt(receipt);
  await expect(page.getByText("Claude가 요청을 받았습니다.")).toBeVisible();
  await expect(page.getByText("Claude 요청 수신 확인 중…")).toHaveCount(0);
  await ask.click();
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([
    {
      sessionId: "s1",
      text: '[canvas] {"surface_id":"orders","action":"explain_order","context":{}}',
    },
  ]);
  await page.clock.install();
  await page.evaluate(() =>
    window.__metamong.session({ session_id: "s1", title: "새 세션", status: "done", warnings: [] }),
  );
  await outputPrompt();
  await expect(async () => {
    await ask.click();
    expect(await page.evaluate(() => window.__metamong.calls.sent)).toHaveLength(2);
  }).toPass();
  await page.clock.fastForward(10_001);
  await expect(
    page.getByText("Claude의 요청 수신 여부를 확인하지 못했습니다. 대화 기록을 확인해 주세요."),
  ).toBeVisible();
  await expect(page.getByText("Claude가 요청을 받았습니다.")).toHaveCount(0);
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toHaveLength(2);
});

test("deletes only the selected card from a canvas page", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => window.__metamong !== undefined);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.evaluate(() => {
    const m = window.__metamong;
    m.surface("s1", { id: "overview", kind: "a2ui", title: "Overview", payload: [], revision: 3 });
    m.surface("s1", {
      id: "old",
      kind: "a2ui",
      title: "Old order",
      page: "Orders",
      payload: [],
      revision: 1,
    });
    m.surface("s1", {
      id: "current",
      kind: "a2ui",
      title: "Current order",
      page: "Orders",
      payload: [],
      revision: 2,
    });
  });
  const orders = page.getByRole("tab", { name: "Orders" });
  await orders.click();
  const actions = page.getByLabel("카드 메뉴: Old order", { exact: true });
  const remove = page.getByRole("button", { name: "카드 삭제: Old order", exact: true });
  await expect(remove).toBeHidden();
  await actions.click();
  await expect(remove).toBeVisible();
  await actions.press("Escape");
  await expect(remove).toBeHidden();
  await actions.click();
  await remove.click();
  await expect(page.getByText("Old order", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Current order", { exact: true })).toBeVisible();
  await expect(orders).toHaveAttribute("aria-selected", "true");
});

test("deletes the current canvas page without closing the session", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => window.__metamong !== undefined);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.evaluate(() => {
    const m = window.__metamong;
    m.surface("s1", { id: "overview", kind: "a2ui", title: "Overview", payload: [], revision: 1 });
    m.surface("s1", {
      id: "orders",
      kind: "a2ui",
      title: "Orders list",
      page: "Orders",
      payload: [],
      revision: 2,
    });
  });

  const orders = page.getByRole("tab", { name: "Orders" });
  await orders.click();
  const tabs = page.getByRole("tablist", { name: "캔버스 페이지" });
  const removePage = tabs.getByRole("button", { name: "페이지 삭제: Orders", exact: true });
  await expect(tabs.getByRole("button", { name: "페이지 삭제: 기본", exact: true })).toHaveCount(0);
  await page.evaluate(() => window.__metamong.allowCanvasDelete(false));
  await removePage.click();
  await expect(removePage).toBeEnabled();
  await expect(orders).toHaveAttribute("aria-selected", "true");
  await page.evaluate(() => window.__metamong.allowCanvasDelete(true));
  await removePage.click();
  await expect(orders).toHaveCount(0);
  await expect(page.getByText("Overview", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__metamong.calls.closed)).toEqual([]);
  await page.getByRole("button", { name: "삭제 실행 취소" }).click();
  await expect(orders).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("Orders list", { exact: true })).toBeVisible();
  await removePage.click();
  await expect(orders).toHaveCount(0);

  await expect(tabs.getByRole("tab", { name: "기본", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await tabs.getByRole("button", { name: "페이지 삭제: 기본", exact: true }).click();
  await expect(page.getByText("No surfaces yet.")).toBeVisible();
});

test("closes and deletes a dedicated panel from the canvas menu", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => window.__metamong !== undefined);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  const menu = page.getByLabel("캔버스 메뉴", { exact: true });
  await expect(menu).toHaveCount(0);
  await page.evaluate(() => {
    window.__metamong.surface("s1", {
      id: "shipment",
      kind: "a2ui",
      title: "Shipment",
      display: "panel",
      payload: [],
      revision: 1,
    });
  });
  const manage = page.getByText("패널 관리", { exact: true });
  const shipment = page.getByRole("button", { name: "Shipment", exact: true });
  await expect(manage).toBeHidden();
  await menu.click();
  await expect(shipment).toBeHidden();
  await manage.click();
  await shipment.click();
  await page.getByRole("button", { name: "패널 닫기" }).click();
  await expect(shipment).toBeVisible();
  await shipment.click();
  await page.getByRole("button", { name: "패널 삭제" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(shipment).toHaveCount(0);
  await expect(menu).toHaveCount(0);
});

test("tells the user a deleted panel has no pre-drawn screen", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => window.__metamong !== undefined);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.evaluate(() => {
    const m = window.__metamong;
    const catalogId = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
    m.surface("s1", {
      id: "order",
      kind: "a2ui",
      title: "Order",
      payload: [
        {
          version: "1.0",
          createSurface: {
            surfaceId: "order",
            catalogId,
            components: [
              {
                id: "root",
                component: "Button",
                child: "label",
                action: { event: { name: "open", context: { surface_id: "shipment" } } },
              },
              { id: "label", component: "Text", text: "View shipment" },
            ],
          },
        },
      ],
      revision: 1,
    });
    m.surface("s1", {
      id: "shipment",
      kind: "a2ui",
      title: "Shipment",
      display: "panel",
      payload: [],
      revision: 2,
    });
  });
  const open = page.getByRole("button", { name: "View shipment" });
  const dialog = page.getByRole("dialog");
  await open.click();
  await expect(dialog).toHaveAccessibleName("Shipment");
  await page.getByRole("button", { name: "패널 삭제" }).click();
  await expect(dialog).toHaveCount(0);
  await open.click();
  await expect(dialog).toContainText("미리 그린 화면이 없다");
  await expect(dialog).not.toContainText("아직 그려지지 않은 화면이다");
});

test("dispatches API buttons and prepares Agent requests without writing to the PTY", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForFunction(() => window.__metamong !== undefined);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.evaluate(() => {
    window.__metamong.surface("s1", {
      id: "actions",
      kind: "a2ui",
      revision: 1,
      input: "waiting",
      payload: [
        {
          version: "1.0",
          createSurface: {
            surfaceId: "actions",
            catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
            components: [
              { id: "root", component: "Column", children: ["lookup", "result", "ask", "submit"] },
              {
                id: "lookup",
                component: "Button",
                child: "lookupLabel",
                action: {
                  event: {
                    name: "metamong_api",
                    context: { operation: "orders.getDetail", arguments: { orderId: "A" } },
                  },
                },
              },
              { id: "lookupLabel", component: "Text", text: "조회" },
              {
                id: "result",
                component: "Text",
                text: { "@path": "/api/results/orders.getDetail/status" },
              },
              {
                id: "ask",
                component: "Button",
                child: "askLabel",
                action: {
                  event: {
                    name: "metamong_agent",
                    context: { action: "explain_order", arguments: { orderId: "A" } },
                  },
                },
              },
              { id: "askLabel", component: "Text", text: "Agent에게 질문" },
              {
                id: "submit",
                component: "Button",
                child: "submitLabel",
                action: { event: { name: "submit" } },
              },
              { id: "submitLabel", component: "Text", text: "제출" },
            ],
          },
        },
      ],
    });
    window.__metamong.session({
      session_id: "s1",
      title: "새 세션",
      status: "working",
      warnings: [],
    });
  });

  const ask = page.getByRole("button", { name: "Agent에게 질문" });
  await expect(ask).toHaveAttribute("aria-description", "Agent 요청 초안 · Agent가 작업 중입니다");
  await expect(page.getByRole("button", { name: "조회" })).toHaveAttribute(
    "aria-description",
    "등록 API 조회",
  );
  await expect(page.getByText("응답 대기 1건", { exact: true })).toBeVisible();
  await ask.click();
  await expect(page.getByText("Agent가 작업 중입니다")).toBeVisible();
  await page.evaluate(() => {
    window.__metamong.session({ session_id: "s1", title: "새 세션", status: "done", warnings: [] });
  });
  await expect(page.getByText("Agent가 작업 중입니다")).toBeHidden();
  await expect(page.getByRole("textbox", { name: "Agent 요청 초안" })).toHaveCount(0);
  await page.evaluate(() => {
    window.__metamong.session({
      session_id: "s1",
      title: "새 세션",
      status: "working",
      warnings: [],
    });
  });
  await expect(page.getByText("Agent가 작업 중입니다")).toBeHidden();
  await page.getByRole("button", { name: "조회" }).click();
  await expect(page.getByText("shipped")).toBeVisible();
  await expect(page.getByText("마지막 조회 성공", { exact: false })).toBeVisible();
  expect(await page.evaluate(() => window.__metamong.calls.submits)).toHaveLength(0);
  await page.getByRole("button", { name: "제출", exact: true }).click();
  await expect(page.getByText("제출됨")).toBeVisible();
  await expect(page.getByText("응답 대기 1건", { exact: true })).toHaveCount(0);
  await page.evaluate(() => window.__metamong.failCanvasAPI(true));
  await page.getByRole("button", { name: "조회" }).click();
  await expect(page.getByText("배송 상태를 조회하지 못했습니다.")).toBeVisible();
  await expect(page.getByText("shipped")).toBeVisible();
  await page.evaluate(() => window.__metamong.failCanvasAPI(false));
  await page.getByRole("button", { name: "API 조회 재시도" }).click();
  await expect(page.getByText("배송 상태를 조회하지 못했습니다.")).toHaveCount(0);
  await page.evaluate(() => {
    window.__metamong.session({ session_id: "s1", title: "새 세션", status: "done", warnings: [] });
  });
  await expect(page.getByRole("button", { name: "Agent 요청 복사" })).toHaveCount(0);
  await ask.click();
  await expect(page.getByRole("textbox", { name: "Agent 요청 초안" })).toHaveValue(
    '[canvas] {"surface_id":"actions","action":"explain_order","context":{"orderId":"A"}}',
  );
  await page.getByRole("button", { name: "Agent 요청 복사" }).click();
  await page.getByText("액션 기록", { exact: true }).click();
  await expect(page.getByText("폼 제출", { exact: false })).toBeVisible();
  await expect(page.getByText("초안 복사됨", { exact: false })).toBeVisible();
  expect(await page.evaluate(() => window.__metamong.calls.copied)).toHaveLength(1);
  expect(await page.evaluate(() => window.__metamong.calls.submits)).toHaveLength(1);
  const apiCalls = await page.evaluate(() => window.__metamong.calls.api);
  expect(apiCalls).toHaveLength(3);
  for (const call of apiCalls) {
    expect(call).toEqual({
      session_id: "s1",
      surface_id: "actions",
      revision: 1,
      operation: "orders.getDetail",
      arguments: { orderId: "A" },
    });
  }
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([]);
  expect(await page.evaluate(() => window.__metamong.calls.writes)).toEqual([]);
});

test("a rendered surface appears and updates in place", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => window.__metamong !== undefined);
  await page.getByRole("button", { name: "새 세션" }).first().click();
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
  await page.waitForFunction(() => window.__metamong !== undefined);
  const add = page.getByRole("button", { name: "새 세션" }).first();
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

test("jumps to a waiting form and opens its detail panel locally", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => window.__metamong !== undefined);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.evaluate(() => {
    const m = window.__metamong;
    m.surface("s1", { id: "main", kind: "a2ui", title: "Overview", payload: [], revision: 1 });
    m.surface("s1", {
      id: "orders-summary",
      kind: "a2ui",
      title: "Orders summary",
      page: "Orders",
      layout: { x: 0, y: 0, w: 12, h: 40 },
      payload: [],
      revision: 2,
    });
    m.surface("s1", {
      id: "form",
      kind: "a2ui",
      title: "Orders form",
      page: "Orders",
      input: "waiting",
      revision: 3,
      payload: [
        {
          version: "1.0",
          createSurface: {
            surfaceId: "form",
            catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
            components: [
              { id: "root", component: "Column", children: ["details", "submit"] },
              {
                id: "details",
                component: "Button",
                child: "detailLabel",
                action: { event: { name: "open", context: { surface_id: "details" } } },
              },
              { id: "detailLabel", component: "Text", text: "View details" },
              {
                id: "submit",
                component: "Button",
                child: "submitLabel",
                action: { event: { name: "submit" } },
              },
              { id: "submitLabel", component: "Text", text: "Submit order" },
            ],
          },
        },
      ],
    });
  });

  await expect(page.getByRole("tab", { name: "기본" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "대화" }).click();
  await page.locator("metamong-chat").getByRole("button", { name: "폼으로 이동" }).click();
  await expect(page.getByRole("tab", { name: "Orders" })).toHaveAttribute("aria-selected", "true");
  const viewDetails = page.getByRole("button", { name: "View details" });
  await expect(viewDetails).toBeInViewport();
  await viewDetails.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("아직 그려지지 않은 화면이다");
  await page.evaluate(() => {
    const m = window.__metamong;
    const catalogId = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
    m.surface("s1", {
      id: "details",
      kind: "a2ui",
      title: "Order details",
      payload: [
        {
          version: "1.0",
          createSurface: {
            surfaceId: "details",
            catalogId,
            components: [
              {
                id: "root",
                component: "Button",
                child: "label",
                action: { event: { name: "open", context: { surface_id: "shipment" } } },
              },
              { id: "label", component: "Text", text: "View shipment" },
            ],
          },
        },
      ],
      display: "panel",
      revision: 4,
    });
    m.surface("s1", {
      id: "shipment",
      kind: "a2ui",
      title: "Shipment",
      payload: [
        {
          version: "1.0",
          createSurface: {
            surfaceId: "shipment",
            catalogId,
            components: [{ id: "root", component: "Text", text: "Package dispatched" }],
          },
        },
      ],
      display: "panel",
      revision: 5,
    });
  });
  await expect(dialog).toHaveAccessibleName("Order details");
  await dialog.getByRole("button", { name: "View shipment" }).click();
  await expect(dialog).toHaveAccessibleName("Shipment");
  await expect(dialog.getByText("Package dispatched")).toBeVisible();
  expect(await page.evaluate(() => window.__metamong.calls.submits)).toEqual([]);
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([]);
  await expect(page.getByRole("button", { name: "패널 닫기" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Submit order" }).click();
  await expect(page.getByText("제출됨")).toBeVisible();
  await viewDetails.click({ timeout: 3000 });
  await expect(dialog).toHaveAccessibleName("Order details");
  expect(await page.evaluate(() => window.__metamong.calls.submits)).toHaveLength(1);
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([]);
});
