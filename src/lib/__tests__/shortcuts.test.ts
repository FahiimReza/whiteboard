import { describe, expect, it } from "vitest";
import { SHORTCUTS, isHelpChord, isQuickCaptureChord } from "../shortcuts";

describe("shortcuts registry (#9/#25)", () => {
  it("ids are unique and every entry has keys + action", () => {
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(SHORTCUTS.length);
    for (const s of SHORTCUTS) {
      expect(s.keys.length).toBeGreaterThan(0);
      expect(s.action.length).toBeGreaterThan(0);
    }
  });
  it("chord detectors match Ctrl+Shift+N / Ctrl+/ and reject others", () => {
    expect(isQuickCaptureChord({ ctrlKey: true, shiftKey: true, key: "N" })).toBe(true);
    expect(isQuickCaptureChord({ ctrlKey: true, key: "n" })).toBe(false);
    expect(isQuickCaptureChord({ key: "n" })).toBe(false);
    expect(isHelpChord({ ctrlKey: true, key: "/" })).toBe(true);
    expect(isHelpChord({ metaKey: true, key: "/" })).toBe(true);
    expect(isHelpChord({ key: "/" })).toBe(false);
  });
});
