import { describe, expect, it } from "vitest";

import {
  DEFAULT_THEME,
  isThemeId,
  normalizeThemeId,
  THEME_ATTRIBUTE,
  THEME_IDS,
} from "./theme";

describe("theme ids", () => {
  it("is dark-only: a single carbon palette (the kit/portfolio default)", () => {
    expect(THEME_IDS).toEqual(["carbon"]);
  });

  it("has a default that is one of the declared themes", () => {
    expect(THEME_IDS).toContain(DEFAULT_THEME);
    expect(DEFAULT_THEME).toBe("carbon");
  });

  it("uses unique, url-safe identifiers", () => {
    for (const id of THEME_IDS) {
      expect(id).toMatch(/^[a-z0-9-]+$/);
    }
    expect(new Set(THEME_IDS).size).toBe(THEME_IDS.length);
  });
});

describe("normalizeThemeId", () => {
  it("falls back to the default for anything unrecognised", () => {
    for (const value of [
      "not-a-theme",
      "matrix",
      "phosphor",
      "",
      null,
      undefined,
      42,
      { id: "carbon" },
    ]) {
      expect(normalizeThemeId(value)).toBe(DEFAULT_THEME);
    }
  });

  it("keeps a valid id", () => {
    for (const id of THEME_IDS) {
      expect(normalizeThemeId(id)).toBe(id);
    }
  });
});

describe("isThemeId", () => {
  it("accepts a declared id and rejects everything else", () => {
    expect(isThemeId(THEME_IDS[0])).toBe(true);
    expect(isThemeId("matrix")).toBe(false);
    expect(isThemeId(null)).toBe(false);
  });
});

describe("the attribute the CSS selects on", () => {
  it("is data-theme", () => {
    expect(THEME_ATTRIBUTE).toBe("data-theme");
  });
});
