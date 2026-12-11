import { beforeEach, describe, expect, it } from "vitest";
import { applyTheme, readThemePreference, setThemePreference } from "./theme";

describe("theme", () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.theme;
  });

  it("defaults to system and persists explicit dark/light preferences", () => {
    expect(readThemePreference()).toBe("system");

    setThemePreference("light");
    expect(readThemePreference()).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");

    setThemePreference("dark");
    expect(readThemePreference()).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("resolves system theme without throwing", () => {
    const applied = applyTheme("system");
    expect(applied === "dark" || applied === "light").toBe(true);
    expect(document.documentElement.dataset.theme).toBe(applied);
  });
});
