import { describe, expect, it } from "vitest";
import { errorText, isAppClosing } from "./errors";

function bindingError(cause?: unknown): Error {
  const err = new Error("english message from Go", { cause });
  err.name = "RuntimeError";
  return err;
}

describe("errorText", () => {
  it("shows a binding error by its code in the UI language (spec §4.14)", () => {
    expect(errorText(bindingError({ code: "unsupported_model" }))).toBe(
      "지원하지 않는 Claude 모델입니다.",
    );
  });

  it("puts the values the code carries in the text", () => {
    expect(errorText(bindingError({ code: "api_http_status", status: 503 }))).toBe(
      "API 조회에 실패했습니다 (HTTP 503).",
    );
    expect(
      errorText(bindingError({ code: "api_arg_too_long", field: "orderId", limit: 4096 })),
    ).toBe("API 인자 orderId는 4096바이트 이하의 문자열이어야 합니다.");
  });

  it("shows the fallback for an unknown code or a binding error without a code", () => {
    expect(errorText(bindingError({ code: "something_new" }), "화면을 삭제하지 못했습니다.")).toBe(
      "화면을 삭제하지 못했습니다.",
    );
    expect(errorText(bindingError())).toBe("작업을 완료하지 못했습니다.");
    expect(errorText("not an error")).toBe("작업을 완료하지 못했습니다.");
  });

  it("keeps the message of an error the frontend made itself", () => {
    expect(errorText(new Error("대화 기록을 확인한 뒤 다시 보내세요."))).toBe(
      "대화 기록을 확인한 뒤 다시 보내세요.",
    );
  });
});

describe("isAppClosing", () => {
  it("reports only the closed code", () => {
    expect(isAppClosing(bindingError({ code: "closed" }))).toBe(true);
    expect(isAppClosing(bindingError({ code: "unknown_session" }))).toBe(false);
  });
});

describe("binding error codes", () => {
  // Every code Go can send (docs/errors.md §3) must have its own text, or the
  // user sees only the fallback.
  it("has a text for every code the Go side sends", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    const root = join(__dirname, "../../../internal");
    const goFiles = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return goFiles(path);
        return entry.name.endsWith(".go") && !entry.name.endsWith("_test.go") ? [path] : [];
      });
    const codes = new Set<string>();
    for (const file of goFiles(root)) {
      const source = readFileSync(file, "utf8");
      for (const m of source.matchAll(/uierr\.New\("([a-z_]+)"/g)) codes.add(m[1]);
      for (const m of source.matchAll(/uierr\.CodeCause\("([a-z_]+)"/g)) codes.add(m[1]);
    }
    codes.delete("closed"); // The app is closing; callers show nothing.
    expect(codes.size).toBeGreaterThan(15);
    const missing = [...codes].filter((code) => errorText(bindingError({ code }), "") === "");
    expect(missing).toEqual([]);
  });
});
