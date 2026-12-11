import { preferredLocale, setLocale } from "./lib/i18n";
import { initTheme } from "./lib/theme";
import { initUIPrefs } from "./lib/ui-prefs";

// The language is set before any component module loads, so module-level
// msg() calls see it too. It does not change while the app runs (spec §4.14).
// If the translation cannot load, the app still starts in English.
async function start(): Promise<void> {
  initTheme();
  initUIPrefs();
  const locale = preferredLocale(navigator.languages);
  try {
    await setLocale(locale);
    document.documentElement.lang = locale;
  } catch (err) {
    console.warn("UI language could not load; using English", err);
    document.documentElement.lang = "en";
  }
  await import("./views/metamong-app");
}

void start();
