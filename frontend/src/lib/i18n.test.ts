import { describe, expect, it } from "vitest";
import { preferredLocale } from "./i18n";

describe("preferredLocale", () => {
  it("picks the first supported language by its primary tag (spec §4.14)", () => {
    expect(preferredLocale(["ko-KR", "en-US"])).toBe("ko");
    expect(preferredLocale(["fr-FR", "en-GB", "ko"])).toBe("en");
    expect(preferredLocale(["KO"])).toBe("ko");
  });

  it("falls back to English when no language is supported", () => {
    expect(preferredLocale([])).toBe("en");
    expect(preferredLocale(["ja-JP", "de"])).toBe("en");
  });
});
