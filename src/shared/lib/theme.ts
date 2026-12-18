/**
 * The theme contract — dark only.
 *
 * MiMoney ships ONE palette: `matrix`, the `[data-theme="matrix"]` tokens in
 * `src/app/theme.css`. There is no light mode and no switcher, so the only
 * thing this module owns is the id, the attribute the CSS selects on, and the
 * fail-safe resolver (an unknown value resolves to `matrix` rather than to
 * nothing — an invisible page is worse than a palette the reader did not pick).
 */

export const THEME_IDS = ["matrix"] as const;
export type ThemeId = (typeof THEME_IDS)[number];

export const DEFAULT_THEME: ThemeId = "matrix";
export const THEME_ATTRIBUTE = "data-theme";

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && (THEME_IDS as readonly string[]).includes(value);
}

/** Anything unrecognised becomes the default. Never throws, never null. */
export function normalizeThemeId(value: unknown): ThemeId {
  return isThemeId(value) ? value : DEFAULT_THEME;
}
