export type ThemeSetting = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export function normalizeTheme(raw: unknown): ThemeSetting {
  return raw === "light" || raw === "dark" || raw === "system" ? raw : "system";
}

/** Resolve a theme setting to a concrete theme, given the OS preference. */
export function resolveTheme(setting: ThemeSetting, prefersDark: boolean): ResolvedTheme {
  if (setting === "dark") return "dark";
  if (setting === "light") return "light";
  return prefersDark ? "dark" : "light";
}

export function darkClassFor(resolved: ResolvedTheme): string {
  return resolved === "dark" ? "dark" : "";
}
