import { describe, expect, it } from "vitest";
import { darkClassFor, normalizeTheme, resolveTheme } from "../theme";

describe("theme resolution (#10)", () => {
  it("explicit light/dark win over OS preference", () => {
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("light", true)).toBe("light");
  });
  it("system follows OS preference", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });
  it("unknown values normalise to system; dark class only for dark", () => {
    expect(normalizeTheme("bogus")).toBe("system");
    expect(normalizeTheme(undefined)).toBe("system");
    expect(normalizeTheme("dark")).toBe("dark");
    expect(darkClassFor("dark")).toBe("dark");
    expect(darkClassFor("light")).toBe("");
  });
});
