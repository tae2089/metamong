import { afterEach, describe, expect, it } from "vitest";
import { UI_PREFS_CHANGE_EVENT, readUIPrefs, setUIPrefs, type UIPrefs } from "./ui-prefs";

describe("ui-prefs", () => {
  afterEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.density;
    document.documentElement.style.fontSize = "";
  });

  it("clamps font scale bounds, persists prefs, and dispatches change events", () => {
    const events: UIPrefs[] = [];
    const onChange = (e: Event) => events.push((e as CustomEvent<UIPrefs>).detail);
    window.addEventListener(UI_PREFS_CHANGE_EVENT, onChange);

    try {
      expect(setUIPrefs({ fontScale: 0.2 }).fontScale).toBe(0.85);
      expect(setUIPrefs({ fontScale: 3 }).fontScale).toBe(1.25);
      expect(setUIPrefs({ fontScale: Number.NaN }).fontScale).toBe(1);
      expect(setUIPrefs({ fontScale: Number.POSITIVE_INFINITY }).fontScale).toBe(1);

      const updated = setUIPrefs({ density: "compact", fontScale: 1.15 });
      expect(updated).toEqual({ density: "compact", fontScale: 1.15 });
      expect(readUIPrefs()).toEqual({ density: "compact", fontScale: 1.15 });
      expect(document.documentElement.dataset.density).toBe("compact");
      expect(document.documentElement.style.fontSize).toBe("115%");
      expect(events[events.length - 1]).toEqual({ density: "compact", fontScale: 1.15 });
    } finally {
      window.removeEventListener(UI_PREFS_CHANGE_EVENT, onChange);
    }
  });

  it("recovers defaults when stored JSON is corrupted", () => {
    localStorage.setItem("metamong.uiPrefs", "{broken");
    expect(readUIPrefs()).toEqual({ density: "comfortable", fontScale: 1 });
  });
});
