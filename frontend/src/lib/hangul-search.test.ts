import { describe, expect, it } from "vitest";
import { matchesSearch } from "./hangul-search";

describe("hangul-search", () => {
  it("matches case-insensitive substrings and Hangul choseong queries", () => {
    expect(matchesSearch("대시보드 설정", "ㄷㅅㅂㄷ")).toBe(true);
    expect(matchesSearch("매출 추이 차트", "ㅁㅊ ㅊㅇ")).toBe(true);
    expect(matchesSearch("KPI 차트 1", "kpi ㅊㅌ")).toBe(true);
    expect(matchesSearch("Revenue Dashboard", "dash")).toBe(true);
    expect(matchesSearch("대시보드 설정", "대시ㅂㄷ")).toBe(true);
    expect(matchesSearch("대시보드 설정", "ㄱㄴㄷ")).toBe(false);
    expect(matchesSearch("아무 텍스트", "")).toBe(true);
  });
});
