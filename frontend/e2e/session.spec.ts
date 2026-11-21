import { expect, test } from "@playwright/test";
import { openApp, waitForApp } from "./app";

test("shows observed workspace changes only in the matching Bash details", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await page.evaluate(() => {
    const bash = {
      id: "bash-one",
      role: "assistant" as const,
      kind: "tool" as const,
      text: "",
      tool_name: "Bash",
      is_error: false,
      completed: true,
    };
    window.__metamong.chat("s1", {
      replace: false,
      messages: [
        { ...bash, changed_paths: ["reports/updated.txt"] },
        { ...bash, id: "bash-two" },
      ],
    });
  });
  const path = page.getByText("reports/updated.txt", { exact: true });
  await page.getByText("도구 활동 2건", { exact: true }).click();
  const tools = page.locator("metamong-chat li.tool details");
  await expect(tools).toHaveCount(2);
  await expect(path).toBeHidden();
  await tools.nth(1).locator("summary").click();
  await expect(path).toBeHidden();
  await tools.first().locator("summary").click();
  await expect(path).toBeVisible();
});

test("draws a closed tool activity group as one line", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await page.evaluate(() => {
    const tool = {
      role: "assistant" as const,
      kind: "tool" as const,
      text: "",
      tool_name: "Bash",
      is_error: false,
      completed: true,
    };
    window.__metamong.chat("s1", {
      replace: false,
      messages: [1, 2, 3, 4].map((n) => ({ ...tool, id: `tool-${String(n)}` })),
    });
  });
  const summary = page.locator("metamong-chat li.activity > details > summary");
  await expect(summary).toHaveText(/도구 활동 4건/);

  const group = await page.locator("metamong-chat li.activity").boundingBox();
  const line = await summary.boundingBox();

  expect(line?.height).toBeLessThan(24);
  expect(group?.height).toBeLessThan(40);
});

test("folds a finished turn's work under a summary line above the answer", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await page.evaluate(() => {
    const base = { tool_name: "", is_error: false };
    window.__metamong.chat("s1", {
      replace: false,
      messages: [
        {
          ...base,
          id: "q",
          role: "user",
          kind: "text",
          text: "진행해줘.",
          at: "2026-11-20T01:00:00Z",
        },
        {
          ...base,
          id: "t",
          role: "assistant",
          kind: "tool",
          text: "",
          tool_name: "Bash",
          completed: true,
          detail: "ls work",
        },
        {
          ...base,
          id: "a",
          role: "assistant",
          kind: "text",
          text: "final answer",
          at: "2026-11-20T01:02:14Z",
        },
      ],
    });
  });
  const summary = page.locator("metamong-chat li.turn-done > details > summary");
  await expect(summary).toHaveText("2분 14초 작업 완료");
  const step = page.locator("metamong-chat li.tool").filter({ hasText: "ls work" });
  await expect(step).toBeHidden();

  const answer = page.locator("metamong-chat li.assistant").filter({ hasText: "final answer" });
  const line = await summary.boundingBox();
  const closed = await answer.boundingBox();
  if (!line || !closed) throw new Error("missing summary or answer box");
  expect(closed.y).toBeGreaterThanOrEqual(line.y + line.height);

  await summary.click();
  await expect(step).toBeVisible();
  const opened = await answer.boundingBox();
  const shown = await step.boundingBox();
  if (!opened || !shown) throw new Error("missing step or answer box");
  expect(opened.y).toBeGreaterThanOrEqual(shown.y + shown.height);
});

test("opens a new session from a selected assistant answer", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.evaluate(() =>
    window.__metamong.session({
      session_id: "s1",
      title: "원본 대화",
      status: "done",
      warnings: [],
      can_fork: true,
    }),
  );
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await page.evaluate(() =>
    window.__metamong.chat("s1", {
      replace: false,
      messages: [
        {
          id: "answer:0",
          role: "assistant",
          kind: "text",
          text: "선택할 답변",
          tool_name: "",
          is_error: false,
        },
      ],
    }),
  );
  await page.getByRole("button", { name: "이 답변까지 새 탭에서 열기" }).click();
  await expect(page.getByRole("tablist", { name: "세션" }).getByRole("tab")).toHaveCount(2);
  expect(await page.evaluate(() => window.__metamong.calls.forks)).toEqual([
    { sessionId: "s1", through: "answer:0" },
  ]);
});

test("shows an answer without extra indentation and copies it from an icon", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.evaluate(() => {
    window.__metamong.session({
      session_id: "s1",
      title: "원본 대화",
      status: "done",
      warnings: [],
      can_fork: true,
    });
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: (text: string) => (copied.push(text), Promise.resolve()) },
    });
    Object.assign(window, { copied });
  });
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await page.evaluate(() =>
    window.__metamong.chat("s1", {
      replace: false,
      messages: [
        {
          id: "you:0",
          role: "user",
          kind: "text",
          text: "질문",
          tool_name: "",
          is_error: false,
        },
        {
          id: "answer:0",
          role: "assistant",
          kind: "text",
          text: "첫 줄\n둘째 줄",
          tool_name: "",
          is_error: false,
        },
      ],
    }),
  );
  const answer = page.locator('li[data-chat-id="answer:0"]');
  expect(await answer.innerText()).toMatch(/^첫 줄\n둘째 줄\n?$/u);
  expect(await page.locator('li[data-chat-id="you:0"]').innerText()).toBe("질문");
  const fork = answer.getByRole("button", { name: "이 답변까지 새 탭에서 열기" });
  await expect(fork).toHaveText("");
  const copy = answer.getByRole("button", { name: "답변 복사" });
  await expect(copy).toHaveText("");
  await copy.click();
  expect(await page.evaluate(() => (window as unknown as { copied: string[] }).copied)).toEqual([
    "첫 줄\n둘째 줄",
  ]);
  await expect(answer.getByRole("button", { name: "복사됨" })).toBeVisible();
});

test("shows message actions only on hover or focus, with a bordered question and a plain answer", async ({
  page,
}) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.evaluate(() =>
    window.__metamong.session({
      session_id: "s1",
      title: "메시지 모양",
      status: "done",
      warnings: [],
    }),
  );
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await page.evaluate(() =>
    window.__metamong.chat("s1", {
      replace: false,
      messages: [
        {
          id: "you:0",
          role: "user",
          kind: "text",
          text: "질문",
          tool_name: "",
          is_error: false,
          at: "2026-11-20T01:02:00Z",
        },
        {
          id: "answer:0",
          role: "assistant",
          kind: "text",
          text: "답",
          tool_name: "",
          is_error: false,
        },
      ],
    }),
  );
  const question = page.locator('li[data-chat-id="you:0"]');
  const answer = page.locator('li[data-chat-id="answer:0"]');
  const style = (item: typeof answer, property: string) =>
    item.evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), property);
  // The question sits in a bordered bubble; its time and actions sit below the bubble.
  const bubble = question.locator(".bubble");
  expect(await style(bubble, "border-top-style")).toBe("solid");
  expect(await style(question, "border-top-style")).toBe("none");
  const bubbleBox = await bubble.boundingBox();
  const questionActions = await question.locator(".message-actions").boundingBox();
  if (!bubbleBox || !questionActions) throw new Error("question bubble or actions not laid out");
  expect(questionActions.y).toBeGreaterThanOrEqual(bubbleBox.y + bubbleBox.height);
  expect(await style(answer, "border-left-style")).toBe("none");
  expect(await style(answer, "background-color")).toBe("rgba(0, 0, 0, 0)");
  const actions = answer.locator(".message-actions");
  // Reads the opacity once the fade has finished.
  const opacity = () =>
    actions.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((animation) => animation.finished));
      return getComputedStyle(el).opacity;
    });
  await page.mouse.move(0, 0);
  await expect.poll(opacity).toBe("0");
  await answer.hover();
  await expect.poll(opacity).toBe("1");
  await page.mouse.move(0, 0);
  await expect.poll(opacity).toBe("0");
  await answer.getByRole("button", { name: "답변 복사" }).focus();
  await expect.poll(opacity).toBe("1");
  await answer.getByRole("button", { name: "답변 복사" }).click();
  await answer.getByRole("button", { name: /복사/u }).blur();
  await page.mouse.move(0, 0);
  // The copy result stays readable after the pointer leaves.
  await expect.poll(opacity).toBe("1");
});

test("shows the fast mode request when the session view mounts", async ({ page }) => {
  await openApp(page);
  await page.evaluate(() =>
    window.__metamong.session({
      session_id: "s1",
      title: "빠른 모드 요청",
      status: "idle",
      warnings: [],
      requested_model: "opus",
      requested_effort: "medium",
      fast_mode_requested: true,
    }),
  );
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await page.getByRole("button", { name: "현재 세션 모델 변경" }).click();
  await expect(page.getByRole("checkbox", { name: "빠른 모드" })).toBeChecked();
  await expect(page.getByRole("button", { name: /Opus/u })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("빠른 모드 요청됨 · 적용 여부 미확인")).toBeVisible();
  await expect(page.getByRole("button", { name: "중간", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("opens the app's fast mode setting for /fast without changing it", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "메시지" });
  await editor.fill("/fast");
  await editor.press("Enter");
  await expect(page.getByRole("checkbox", { name: "빠른 모드" })).toBeVisible();
  await expect(page.locator("metamong-terminal")).toBeHidden();
  const calls = await page.evaluate(() => window.__metamong.calls);
  expect(calls.writes).toEqual([]);
  expect(calls.modelChanges).toEqual([]);
  expect(calls.sent).toEqual([]);
});

test("recovers an unacknowledged queue item after reload without resending it", async ({
  page,
}) => {
  await openApp(page);
  await page.evaluate(() => {
    localStorage.setItem(
      "metamong.chat.queue.s1",
      JSON.stringify({
        drafts: [{ text: "배송 확인", receiptId: "missing-receipt" }],
        awaitingCompletion: "missing-receipt",
      }),
    );
  });
  await page.reload();
  await waitForApp(page);
  await page.evaluate(() =>
    window.__metamong.session({
      session_id: "s1",
      title: "배송",
      status: "done",
      warnings: [],
    }),
  );
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await page.getByText("보낼 메시지 대기 목록 · 1건").click();
  const send = page.getByRole("button", { name: "지금 보내기" });
  await expect(send).toBeDisabled();
  await page.getByRole("button", { name: "수신 확인 중단" }).click();
  await expect(send).toBeEnabled();
  await page.getByRole("button", { name: "입력창으로" }).click();
  await expect(page.getByRole("textbox", { name: "메시지", exact: true })).toHaveValue("배송 확인");
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([]);
});

for (const failed of [false, true]) {
  test(`keeps a submitted queue item across reload until Claude reports ${failed ? "failure" : "completion"}`, async ({
    page,
  }) => {
    await openApp(page);
    const publish = (
      status: "working" | "done",
      receipt?: string,
      completed?: string,
      failure = false,
    ) =>
      page.evaluate(
        ({ status, receipt, completed, failure }) =>
          window.__metamong.session({
            session_id: "s1",
            title: "대기열 검증",
            status,
            warnings: [],
            received_prompt_id: receipt,
            completed_prompt_id: completed,
            completed_prompt_failed: failure,
          }),
        { status, receipt, completed, failure },
      );
    await publish("working");
    await page.getByRole("button", { name: "대화", exact: true }).click();
    await page.getByRole("textbox", { name: "메시지", exact: true }).fill("다음 주문 확인");
    await page.getByRole("button", { name: "대기 목록에 추가" }).click();
    await page.getByRole("textbox", { name: "메시지", exact: true }).fill("그다음 주문 확인");
    await page.getByRole("button", { name: "대기 목록에 추가" }).click();
    await page.getByText("보낼 메시지 대기 목록 · 2건").click();
    const sends = page.getByRole("button", { name: "지금 보내기" });
    await expect(sends.first()).toBeDisabled();
    await publish("done");
    await sends.first().click();
    const receipt = await page.evaluate(() => window.__metamong.calls.lastReceiptId);
    expect(receipt).toBeTruthy();
    await expect(sends.first()).toBeDisabled();
    await page.reload();
    await waitForApp(page);
    await publish("done");
    const chat = page.getByRole("button", { name: "대화", exact: true });
    if ((await chat.getAttribute("aria-pressed")) !== "true") await chat.click();
    await page.getByText("보낼 메시지 대기 목록 · 2건").click();
    await expect(sends.first()).toBeDisabled();
    expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([]);
    await publish("done", "unrelated");
    await expect(sends.first()).toBeDisabled();
    await publish("done", receipt);
    await expect(page.getByText("보낼 메시지 대기 목록 · 1건")).toBeVisible();
    await expect(sends).toBeDisabled();
    await publish("done", receipt, "unrelated", failed);
    await expect(sends).toBeDisabled();
    const failureNotice = page.getByText(/이전 대기 메시지의 Claude 응답이 실패했습니다/u);
    await expect(failureNotice).toHaveCount(0);
    await publish("done", receipt, receipt, failed);
    await expect(sends).toBeEnabled();
    if (failed) await expect(failureNotice).toBeVisible();
    else await expect(failureNotice).toHaveCount(0);
    expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([]);
  });
}

test("runs clear in the same session after confirmation and keeps the canvas", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화", exact: true }).click();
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
            components: [{ id: "root", component: "Text", text: "보존할 주문 카드" }],
          },
        },
      ],
    });
    window.__metamong.chat("s1", {
      replace: false,
      messages: [
        {
          id: "old",
          role: "assistant",
          kind: "text",
          text: "이전 컨텍스트",
          tool_name: "",
          is_error: false,
        },
      ],
    });
  });
  await expect(page.getByText("보존할 주문 카드")).toBeVisible();
  await expect(page.getByText("이전 컨텍스트")).toBeVisible();
  const editor = page.getByRole("textbox", { name: "메시지" });
  await page.evaluate(() => window.__metamong.allowConversationClear(false));
  await editor.fill("/clear");
  await editor.press("Enter");
  await expect(editor).toHaveValue("");
  await expect(page.locator("metamong-terminal")).toBeHidden();
  await expect(page.getByText("이전 컨텍스트")).toBeVisible();
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([]);
  // Claude redraws its prompt after the view switch resizes the terminal.
  await page.evaluate(() =>
    window.__metamong.output(
      "s1",
      "\x1b[2J\x1b[H\x1b[?2004h────────────\r\n❯ \r\n────────────\x1b[2;3H",
    ),
  );
  // Pass the terminal's redraw quiet period before Claude's prompt is claimed.
  await page.waitForTimeout(150);
  await page.evaluate(() => window.__metamong.allowConversationClear(true));
  await editor.fill("/clear");
  await editor.press("Enter");
  await expect
    .poll(() => page.evaluate(() => window.__metamong.calls.sent))
    .toEqual([{ sessionId: "s1", text: "/clear" }]);
  await expect(page.locator("metamong-terminal")).toBeHidden();
  expect(await page.evaluate(() => window.__metamong.calls.writes)).toEqual([]);
  await page.evaluate(() => window.__metamong.chat("s1", { replace: true, messages: [] }));
  await expect(page.getByText("이전 컨텍스트")).toHaveCount(0);
  await expect(page.getByText("보존할 주문 카드")).toBeVisible();
});

test("jumps to my message from the rail", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  const filler = Array.from({ length: 40 }, (_, i) => `line ${String(i)}`).join("\n");
  await page.evaluate(
    (text) =>
      window.__metamong.chat("s1", {
        replace: true,
        messages: [
          { id: "u1", role: "user", kind: "text", text: "첫 질문", tool_name: "", is_error: false },
          { id: "a1", role: "assistant", kind: "text", text, tool_name: "", is_error: false },
          {
            id: "u2",
            role: "user",
            kind: "text",
            text: "둘째 질문",
            tool_name: "",
            is_error: false,
          },
          { id: "a2", role: "assistant", kind: "text", text, tool_name: "", is_error: false },
        ],
      }),
    filler,
  );
  const rail = page.getByRole("navigation", { name: "내 메시지로 이동" });
  const second = rail.getByRole("button", { name: "2. 둘째 질문" });
  await second.hover();
  await expect(rail.getByText("2. 둘째 질문")).toBeVisible();
  await expect(page.locator('li[data-chat-id="u2"]')).not.toBeInViewport();
  await second.click();
  await expect(page.locator('li[data-chat-id="u2"]')).toBeFocused();
  await expect(page.locator('li[data-chat-id="u2"]')).toBeInViewport();

  await page.mouse.move(0, 0);
  await rail.getByRole("button", { name: "1. 첫 질문" }).focus();
  await expect(rail.getByText("1. 첫 질문")).toBeVisible();
});

test("closes the display settings on Escape after a click", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await page.getByRole("button", { name: "표시 설정" }).click();
  const menu = page.getByRole("group", { name: "표시 설정" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
});

test("shows usage reported by the selected Claude session", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await page.evaluate(() =>
    window.__metamong.session({
      session_id: "s1",
      title: "사용량 검증",
      status: "done",
      warnings: [],
      usage: {
        context_window: { context_window_size: 200000, used_percentage: 0 },
        rate_limits: { five_hour: { used_percentage: 21, resets_at: 1780000000 } },
      },
    }),
  );
  const ring = page.getByRole("button", { name: "컨텍스트 사용량" });
  await expect(ring).toHaveAttribute("title", /컨텍스트 0%/u);
  await ring.click();
  const usage = page.getByRole("group", { name: "Claude 사용량" });
  await expect(usage.getByText(/컨텍스트 0%/u)).toBeVisible();
  await expect(usage.getByText("5시간 사용량 21%")).toBeVisible();
  await expect(usage.getByText(/초기화/u)).toBeVisible();
  await expect(usage.getByText(/7일 사용량/u)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(usage).toHaveCount(0);
});

test("rewinds from an in-chat list into a new tab without leaving the conversation", async ({
  page,
}) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await page.evaluate(() => {
    window.__metamong.session({
      session_id: "s1",
      title: "새 세션",
      status: "done",
      warnings: [],
      can_fork: true,
    });
    const text = (id: string, role: "user" | "assistant", body: string) => ({
      id,
      role,
      kind: "text" as const,
      text: body,
      tool_name: "",
      is_error: false,
    });
    window.__metamong.chat("s1", {
      replace: false,
      messages: [
        text("u1:0", "user", "첫 질문"),
        text("a1:0", "assistant", "첫 답변"),
        text("u2:0", "user", "둘째 질문"),
        text("a2:0", "assistant", "둘째 답변"),
      ],
    });
  });
  const editor = page.getByRole("textbox", { name: "메시지" });
  await editor.fill("/rewind");
  await editor.press("Enter");
  const list = page.getByRole("region", { name: "대화 되감기" });
  await expect(list).toContainText("작업 폴더의 파일은 되돌리지 않습니다");
  await list.getByRole("button", { name: "둘째 질문" }).click();
  await expect
    .poll(() => page.evaluate(() => window.__metamong.calls.forks))
    .toEqual([{ sessionId: "s1", through: "a1:0" }]);
  expect(await page.evaluate(() => window.__metamong.calls.writes)).toEqual([]);
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([]);
});

test("rewinds from a message and shows when it was written", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await page.evaluate(() => {
    window.__metamong.session({
      session_id: "s1",
      title: "새 세션",
      status: "done",
      warnings: [],
      can_fork: true,
    });
    const text = (id: string, role: "user" | "assistant", body: string) => ({
      id,
      role,
      kind: "text" as const,
      text: body,
      tool_name: "",
      is_error: false,
    });
    window.__metamong.chat("s1", {
      replace: false,
      messages: [
        text("u1:0", "user", "첫 질문"),
        text("a1:0", "assistant", "첫 답변"),
        { ...text("u2:0", "user", "둘째 질문"), at: "2026-11-20T01:02:00Z" },
        text("a2:0", "assistant", "둘째 답변"),
      ],
    });
  });
  const message = page.locator('li[data-chat-id="u2:0"]');
  await expect(message.locator("time")).toHaveAttribute("datetime", "2026-11-20T01:02:00Z");
  await expect(page.locator('li[data-chat-id="u1:0"]').getByRole("button")).toHaveCount(0);
  await message.getByRole("button", { name: "이 메시지 전으로 되감기 (새 탭)" }).click();
  await expect
    .poll(() => page.evaluate(() => window.__metamong.calls.forks))
    .toEqual([{ sessionId: "s1", through: "a1:0" }]);
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([]);
});

test("shows the observed permission mode and requests changes in the menu", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await page.evaluate(() =>
    window.__metamong.session({
      session_id: "s1",
      title: "새 세션",
      status: "idle",
      warnings: [],
      permission_mode: "plan",
    }),
  );
  await page.getByRole("button", { name: "현재 세션 모델 변경" }).click();
  await expect(page.getByText("권한 모드 · 계획")).toBeVisible();
  await page.getByRole("combobox", { name: "권한 모드 변경" }).selectOption("manual");
  await expect(page.getByText("수동 확인 요청됨 · Claude 확인 전")).toBeVisible();
  await expect(page.getByRole("button", { name: /Claude에서/u })).toHaveCount(0);
});

test("opens the permission mode menu for /permissions in the conversation", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await page.waitForTimeout(150);
  const editor = page.getByRole("textbox", { name: "메시지" });
  await editor.fill("/permissions");
  await editor.press("Enter");
  await expect(page.getByRole("combobox", { name: "권한 모드 변경" })).toBeFocused();
  await expect(page.getByRole("button", { name: "대화", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator("metamong-terminal")).toBeHidden();
});

test("requests an answer image only when the user opens its preview", async ({ page }) => {
  let requests = 0;
  await page.route("https://example.com/chart.svg", async (route) => {
    requests++;
    await route.fulfill({
      contentType: "image/svg+xml",
      headers: { "access-control-allow-origin": "*" },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
    });
  });
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await page.evaluate(() =>
    window.__metamong.chat("s1", {
      replace: false,
      messages: [
        {
          id: "a1",
          role: "assistant",
          kind: "text",
          tool_name: "",
          is_error: false,
          text: "![주문 차트](https://example.com/chart.svg)",
        },
      ],
    }),
  );
  const preview = page.getByRole("button", { name: /이미지 미리보기.*example.com/u });
  const image = page.getByRole("img", { name: "주문 차트" });
  await expect(preview).toBeVisible();
  await expect(image).toHaveCount(0);
  expect(requests).toBe(0);
  await preview.click();
  await expect.poll(() => requests).toBe(1);
  await expect.poll(() => image.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(10);
  await preview.click();
  await expect(image).toHaveCount(0);
});

test("shows a sent message immediately and reconciles it with Claude history", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await page.getByRole("textbox", { name: "메시지" }).fill("오늘 주문 보여줘");
  await page.getByRole("button", { name: "보내기", exact: true }).click();
  const bubble = page.locator("metamong-chat li.user");
  await expect(bubble).toHaveText(/오늘 주문 보여줘.*수신 확인 중/su);
  await page.evaluate(() =>
    window.__metamong.chat("s1", {
      replace: false,
      messages: [
        {
          id: "u1",
          role: "user",
          kind: "text",
          text: "오늘 주문 보여줘",
          tool_name: "",
          is_error: false,
        },
      ],
    }),
  );
  await expect(bubble).toHaveCount(1);
  await expect(bubble).toHaveText("오늘 주문 보여줘");
});

test("runs app slash commands in the selected session", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  const draft = page.getByRole("textbox", { name: "메시지" });
  const commands = page.getByRole("listbox", { name: "명령어" });
  const transcript = page.locator(".transcript");
  const before = await draft.boundingBox();
  const shownBefore = await transcript.boundingBox();
  await draft.fill("/");
  await expect(commands).toBeVisible();
  const after = await draft.boundingBox();
  const list = await commands.boundingBox();
  expect(after?.y).toBe(before?.y);
  expect((list?.y ?? 0) + (list?.height ?? 0)).toBeLessThanOrEqual(after?.y ?? 0);
  expect((await transcript.boundingBox())?.height).toBe(shownBefore?.height);
  for (const name of [
    "model",
    "mcp",
    "effort",
    "stop",
    "new",
    "terminal",
    "canvas",
    "resume",
    "fork",
    "compact",
    "clear",
    "plan",
    "order-check",
  ]) {
    await expect(
      commands
        .getByRole("option")
        .filter({ has: page.locator("code", { hasText: new RegExp(`^/${name}$`, "u") }) }),
    ).toBeVisible();
  }
  await draft.press("ArrowDown");
  await expect(commands.getByRole("option", { name: /\/mcp/u })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await draft.press("Escape");
  await expect(commands).toBeHidden();
  await expect(draft).toHaveValue("/");
  await draft.fill("/stop");
  await expect(commands.getByRole("option")).toHaveAttribute("aria-disabled", "true");
  await page.evaluate(() =>
    window.__metamong.session({
      session_id: "s1",
      title: "새 세션",
      status: "working",
      warnings: [],
    }),
  );
  await draft.press("Enter");
  await expect(commands).toBeHidden();
  await expect
    .poll(() => page.evaluate(() => window.__metamong.calls.writes))
    .toEqual([{ sessionId: "s1", data: "\x1b" }]);
  await draft.fill("/canvas");
  await draft.press("Enter");
  await expect(page.locator("metamong-canvas")).toBeHidden();
  await draft.fill("/canvas");
  await draft.press("Enter");
  await expect(page.locator("metamong-canvas")).toBeVisible();
  await draft.fill("/terminal");
  await draft.press("Enter");
  await expect(page.locator("metamong-terminal")).toBeVisible();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await draft.fill("/new");
  await draft.press("Enter");
  await expect(page.getByRole("tablist", { name: "세션" }).getByRole("tab")).toHaveCount(2);
});

test("shows MCP server status in chat without opening the terminal", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  const draft = page.getByRole("textbox", { name: "메시지" });
  await draft.fill("/mc");
  await draft.press("Enter");
  const panel = page.getByRole("region", { name: "MCP 서버" });
  await expect(panel.getByText("example")).toBeVisible();
  await expect(panel.getByText("연결됨")).toBeVisible();
  await expect(panel.getByText("작업 폴더의 연결 점검 결과입니다.")).toBeVisible();
  await expect(panel.getByRole("button", { name: "닫기" })).toBeFocused();
  const panelBox = await panel.boundingBox();
  const draftBox = await draft.boundingBox();
  if (!panelBox || !draftBox) throw new Error("MCP panel or composer is missing");
  expect(draftBox.y - (panelBox.y + panelBox.height)).toBeLessThan(24);
  expect(draftBox.y).toBeGreaterThanOrEqual(panelBox.y + panelBox.height);
  await expect(page.locator("metamong-terminal")).toBeHidden();
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([]);
  expect(await page.evaluate(() => window.__metamong.calls.writes)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(draft).toBeFocused();
});

test("does not write MCP to a confirmed empty terminal prompt", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.evaluate(() =>
    window.__metamong.output(
      "s1",
      "\x1b[2J\x1b[H\x1b[?2004h────────────\r\n❯ \r\n────────────\x1b[2;3H",
    ),
  );
  await page.getByRole("button", { name: "대화", exact: true }).click();
  const draft = page.getByRole("textbox", { name: "메시지" });
  await draft.fill("/mcp");
  await draft.press("Enter");
  await expect(page.getByRole("region", { name: "MCP 서버" })).toBeVisible();
  await expect(page.locator("metamong-terminal")).toBeHidden();
  expect(await page.evaluate(() => window.__metamong.calls.writes)).toEqual([]);
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([]);
});

test("answers Claude's question and switches to the terminal view without a setup panel", async ({
  page,
}) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화" }).click();
  await page.evaluate(() =>
    window.__metamong.permissions("s1", [
      {
        id: "question",
        tool: "AskUserQuestion",
        command: "",
        expires_at: new Date().toISOString(),
        questions: [
          {
            question: "Color?",
            multiple: false,
            options: [
              { label: "Blue", description: "Cool color" },
              { label: "Red", description: "Warm color" },
            ],
          },
        ],
      },
    ]),
  );
  await page.getByRole("radio", { name: "Blue Cool color" }).check();
  await page.getByRole("button", { name: "답변 보내기" }).click();
  await expect(page.getByText("선택한 답변을 보냈습니다.")).toBeVisible();
  expect(await page.evaluate(() => window.__metamong.calls.answers)).toEqual([
    { sessionId: "s1", requestId: "question", answers: { "Color?": ["Blue"] } },
  ]);
  await page.getByRole("button", { name: "넓게 보기", exact: true }).click();
  await expect(page.locator("metamong-canvas")).toBeHidden();
  await page.getByRole("button", { name: "캔버스 함께 보기" }).click();
  await expect(page.locator("metamong-canvas")).toBeVisible();
  await expect(page.getByRole("button", { name: "로그인·초기 설정" })).toHaveCount(0);
  await page.getByRole("button", { name: "터미널", exact: true }).click();
  await expect(page.locator("metamong-terminal")).toBeVisible();
  await expect(page.locator("metamong-chat")).toBeHidden();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await expect(page.locator("metamong-terminal")).toBeHidden();
});

test("shows the whole command in a chat permission card", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화" }).click();
  const command = ["echo ok", ...Array(60).fill(""), "rm -rf ~/work"].join("\n");
  await page.evaluate(
    (command) =>
      window.__metamong.permissions("s1", [
        { id: "p1", command, expires_at: new Date().toISOString() },
      ]),
    command,
  );
  const pre = page.getByRole("region", { name: "Bash 실행 권한" }).locator("pre");
  await expect(pre).toHaveText(command);
  expect(await pre.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
});

test("handles a Bash decision in chat and hands other requests to the terminal", async ({
  page,
}) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화" }).click();
  const draft = page.getByRole("textbox", { name: "메시지" });
  await draft.fill("continue after confirmation");
  await page.evaluate(() => {
    window.__metamong.session({
      session_id: "s1",
      title: "새 세션",
      status: "blocked",
      warnings: [],
    });
    window.__metamong.permissions("s1", [
      { id: "p1", command: "printf '<mark>test</mark>'", expires_at: new Date().toISOString() },
      { id: "p2", command: "pwd", expires_at: new Date().toISOString() },
    ]);
  });
  const card = page
    .getByRole("region", { name: "Bash 실행 권한" })
    .filter({ hasText: "<mark>test</mark>" });
  await expect(card.locator("pre")).toHaveText("printf '<mark>test</mark>'");
  await draft.press("Enter");
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([]);
  await card.getByRole("button", { name: "거절" }).click();
  await expect(page.getByText("거절 응답을 보냈습니다.")).toBeVisible();
  expect(await page.evaluate(() => window.__metamong.calls.decisions)).toEqual([
    { sessionId: "s1", requestId: "p1", decision: "deny", reason: "" },
  ]);
  await expect(draft).toHaveValue("continue after confirmation");
  await page.getByRole("button", { name: "터미널에서 확인" }).click();
  await expect(page.getByRole("button", { name: "터미널", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "대화" }).click();
  await expect(page.getByRole("region", { name: "Bash 실행 권한" })).toHaveCount(0);
});

test("allows a command for the session and approves a plan in chat", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화" }).click();
  await page.evaluate(() =>
    window.__metamong.permissions("s1", [
      {
        id: "p1",
        tool: "Bash",
        command: "npm test",
        session_allow: true,
        expires_at: new Date().toISOString(),
      },
      {
        id: "plan",
        tool: "ExitPlanMode",
        command: "## Steps\n- write the test",
        expires_at: new Date().toISOString(),
      },
    ]),
  );
  await page.getByRole("button", { name: "이 명령은 세션 동안 허용" }).click();
  await expect(page.getByText("세션 동안 허용함 · Bash · npm test")).toBeVisible();
  const plan = page.getByRole("region", { name: "Claude 계획" });
  await plan.getByRole("textbox", { name: "계획에 대한 의견" }).fill("add a rollback step");
  await plan.getByRole("button", { name: "계속 계획" }).click();
  await expect(page.getByText("사유: add a rollback step")).toBeVisible();
  expect(await page.evaluate(() => window.__metamong.calls.decisions)).toEqual([
    { sessionId: "s1", requestId: "p1", decision: "allow_session", reason: "" },
    { sessionId: "s1", requestId: "plan", decision: "deny", reason: "add a rollback step" },
  ]);
});

test("new sessions open as tabs and closing moves to the neighbour", async ({ page }) => {
  await openApp(page);
  const tabs = page.getByRole("tab");
  await expect(tabs).toHaveCount(0);

  const add = page.getByRole("button", { name: "새 세션" }).first();
  await add.click();
  await add.click();
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");

  await tabs.nth(1).getByRole("button", { name: "세션 닫기" }).click();
  await expect(tabs).toHaveCount(1);
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
});

test("the terminal shows output, sends input, and reports its size", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();

  // The PTY gets a real size once the terminal is laid out.
  await expect
    .poll(() => page.evaluate(() => window.__metamong.calls.resizes.at(-1)))
    .toMatchObject({ sessionId: "s1", cols: expect.any(Number), rows: expect.any(Number) });
  const size = await page.evaluate(() => window.__metamong.calls.resizes.at(-1));
  expect(size?.cols).toBeGreaterThan(10);
  expect(size?.rows).toBeGreaterThan(2);

  await page.evaluate(() => window.__metamong.output("s1", "hello 메타몽\r\n"));
  await expect(page.locator("metamong-terminal .xterm-rows")).toContainText("hello 메타몽");

  await page.locator("metamong-terminal .xterm").click();
  await page.keyboard.type("ls");
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__metamong.calls.writes
          .filter((w) => w.sessionId === "s1")
          .map((w) => w.data)
          .join(""),
      ),
    )
    .toBe("ls");
});

test("a hidden session keeps its terminal output", async ({ page }) => {
  await openApp(page);
  const add = page.getByRole("button", { name: "새 세션" }).first();
  await add.click();
  await add.click();

  await page.evaluate(() => window.__metamong.output("s1", "while hidden\r\n"));
  await page.getByRole("tab").first().click();

  await expect(page.locator("metamong-terminal:visible .xterm-rows")).toContainText("while hidden");
});

test("the conversation view shows messages and sends typed text", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화" }).click();

  await page.evaluate(() =>
    window.__metamong.chat("s1", {
      replace: false,
      messages: [
        { id: "a1", role: "assistant", kind: "text", text: "안녕", tool_name: "", is_error: false },
      ],
    }),
  );
  await expect(page.getByText("안녕")).toBeVisible();

  const box = page.getByRole("textbox", { name: "메시지" });
  await box.fill("차트 그려줘");
  await box.press("Enter");
  await expect(box).toHaveValue("");
  expect(await page.evaluate(() => window.__metamong.calls.sent)).toEqual([
    { sessionId: "s1", text: "차트 그려줘" },
  ]);
});

test("a conversation view that mounts late shows the earlier messages", async ({ page }) => {
  await openApp(page);
  // The batch is sent before the session's tab, and so its view, exists.
  await page.evaluate(() =>
    window.__metamong.chat("s1", {
      replace: false,
      messages: [
        { id: "u1", role: "user", kind: "text", text: "이전 질문", tool_name: "", is_error: false },
      ],
    }),
  );
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화" }).click();

  await expect(page.getByText("이전 질문")).toBeVisible();
});

test("a failed terminal write is shown until a write succeeds", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  const alert = page.locator("metamong-terminal").getByRole("alert");

  await page.evaluate(() => window.__metamong.failWrites("pty closed"));
  await page.locator("metamong-terminal .xterm").click();
  await page.keyboard.type("a");
  await expect(alert).toContainText("pty closed");

  await page.evaluate(() => window.__metamong.failWrites(""));
  await page.keyboard.type("b");
  await expect(alert).toHaveCount(0);
});

test("switching views does not resend an unchanged terminal size", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await expect.poll(() => page.evaluate(() => window.__metamong.calls.resizes.length)).toBe(1);

  await page.getByRole("button", { name: "대화" }).click();
  await page.getByRole("button", { name: "터미널" }).click();
  await expect(page.locator("metamong-terminal .xterm")).toBeVisible();
  expect(await page.evaluate(() => window.__metamong.calls.resizes.length)).toBe(1);
});

test("tells the user when earlier terminal output cannot be restored", async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => window.__metamong.failTerminalRestore(true));
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await expect(page.locator("metamong-terminal").getByRole("status")).toContainText(
    "이전 터미널 출력을 불러오지 못했습니다",
  );
  await page.evaluate(() => window.__metamong.output("s1", "after\r\n"));
  await expect(page.locator("metamong-terminal .xterm-rows")).toContainText("after");
});

test("moves within soft-wrapped lines before recalling a sent message", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "새 세션" }).first().click();
  await page.getByRole("button", { name: "대화", exact: true }).click();
  await page.evaluate(() =>
    window.__metamong.chat("s1", {
      replace: false,
      messages: [
        {
          id: "u1",
          role: "user",
          kind: "text",
          text: "이전 메시지",
          tool_name: "",
          is_error: false,
        },
      ],
    }),
  );
  const editor = page.getByRole("textbox", { name: "메시지", exact: true });
  const long = "wrapped words ".repeat(40).trim();
  await editor.fill(long);
  await editor.evaluate((el: HTMLTextAreaElement) =>
    el.setSelectionRange(el.value.length, el.value.length),
  );

  await editor.press("ArrowUp");

  await expect(editor).toHaveValue(long);
  expect(await editor.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBeLessThan(
    long.length,
  );

  // ArrowDown on the first visual line moves the caret instead of recalling.
  await editor.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0));
  await editor.press("ArrowDown");

  await expect(editor).toHaveValue(long);

  await editor.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0));
  await editor.press("ArrowUp");

  await expect(editor).toHaveValue("이전 메시지");
});

test("sends a desktop notification only while the window is in the background", async ({
  page,
}) => {
  await openApp(page);
  const publish = (status: "working" | "done" | "blocked") =>
    page.evaluate(
      (status) =>
        window.__metamong.session({ session_id: "s1", title: "배포 확인", status, warnings: [] }),
      status,
    );
  await page.evaluate(() => {
    document.hasFocus = () => true;
  });
  await publish("working");
  await publish("done");
  expect(await page.evaluate(() => window.__metamong.calls.alerts)).toEqual([]);

  await page.evaluate(() => {
    document.hasFocus = () => false;
  });
  await publish("working");
  await publish("blocked");
  await publish("working");
  await publish("done");
  expect(await page.evaluate(() => window.__metamong.calls.alerts)).toEqual([
    { title: "배포 확인", body: "Claude가 답을 기다립니다" },
    { title: "배포 확인", body: "Claude가 응답을 마쳤습니다" },
  ]);
});
