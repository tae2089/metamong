import { configureLocalization } from "@lit/localize";
import { sourceLocale, targetLocales } from "../generated/locale-codes";

/** A language the app's own text is shown in (spec §4.14). */
export type Locale = "en" | "ko";

/**
 * Returns the first language in languages whose primary tag Metamong
 * supports, or English (spec §4.14).
 */
export function preferredLocale(languages: readonly string[]): Locale {
  for (const tag of languages) {
    const primary = tag.split("-")[0]?.toLowerCase();
    if (primary === "ko" || primary === "en") return primary;
  }
  return "en";
}

export const { getLocale, setLocale } = configureLocalization({
  sourceLocale,
  targetLocales,
  loadLocale: (locale) => {
    if (locale === "ko") return import("../generated/locales/ko");
    throw new Error(`unsupported locale ${locale}`);
  },
});
