import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SRC = join(ROOT, "src");
const THEME_CSS = readFileSync(join(SRC, "app/theme.css"), "utf8");
const LAYOUT = readFileSync(join(SRC, "app/layout.tsx"), "utf8");

/** Every declaration `--name: value;` inside a CSS block body. */
function declarations(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const match of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    const name = match[1];
    const value = match[2];
    if (name && value) out.set(name, value.trim());
  }
  return out;
}

const themeBlock = THEME_CSS.match(/@theme(?:\s+static)?\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
const dataBlocks = [
  ...THEME_CSS.matchAll(/\[data-theme="([^"]+)"\]\s*\{([\s\S]*?)\n\}/g),
];
const carbonBody = dataBlocks[0]?.[2] ?? "";

const themeDecls = declarations(themeBlock);
const carbonDecls = declarations(carbonBody);

const colorTokens = (decls: Map<string, string>) =>
  [...decls.keys()].filter((key) => /^--(color-[\w-]+|kpi-|mint-)/.test(key));

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

const SOURCE_FILES = walk(SRC).filter((file) => /\.(tsx?|css|svg)$/.test(file));

/** The matrix / phosphor palettes this app does NOT ship (DESIGN.md §7). */
const LEGACY_HEX = [
  "#39ff7a", // matrix primary
  "#2fbf60", // matrix secondary / dim
  "#1f8040", // matrix muted
  "#4dffa0", // matrix tertiary
  "#030705", // matrix raised / container-low
  "#060d08", // matrix overlay / container
  "#0a140c", // matrix container-high
  "#0f1d12", // matrix container-highest
  "#0d1a10", // matrix bright
  "#0a1a0e", // matrix border-subtle
  "#123d1c", // matrix border-prominent
  "#0a7a2c", // matrix secondary-container
  "#0b6b28", // matrix tertiary-container
  "#001a08", // matrix on-primary
  "#00120a", // matrix on-tertiary
  "#b6ffcd", // matrix on-secondary-container
  "#c6ffdb", // matrix on-tertiary-container
  "#2b0000", // matrix on-error
  "#ff6b6b", // matrix error
];

/** Where a carbon hex may legitimately be literal:
 *  - theme.css: the tokens themselves
 *  - manifest.ts / opengraph-image.tsx: JSON/Satori, no CSS
 *  - icon.svg: a static asset
 *  - layout.tsx: `viewport.themeColor` (OS chrome, no CSS)
 *  - globals.css: the date-picker SVG data URI (a var() cannot be painted
 *    inside a url() data URI) and the comment naming its token */
const CARBON_LITERAL_FILES = [
  "src/app/theme.css",
  "src/app/manifest.ts",
  "src/app/opengraph-image.tsx",
  "src/app/icon.svg",
  "src/app/layout.tsx",
  "src/app/globals.css",
];

describe("carbon theme tokens", () => {
  it('ships exactly one palette: [data-theme="carbon"], dark only', () => {
    expect(dataBlocks.map((block) => block[1])).toEqual(["carbon"]);
    expect(THEME_CSS).not.toMatch(/data-theme="(matrix|phosphor)"/i);
  });

  it("pins the kit master values (sdd-ai-stack/themes/carbon/tokens.css)", () => {
    expect(carbonDecls.get("--color-surface-base")).toBe("#0a0d12");
    expect(carbonDecls.get("--color-surface-raised")).toBe("#11151c");
    expect(carbonDecls.get("--color-surface-overlay")).toBe("#181e27");
    expect(carbonDecls.get("--color-text-primary")).toBe("#f4f1ea");
    expect(carbonDecls.get("--color-text-secondary")).toBe("#94a3b8");
    expect(carbonDecls.get("--color-text-muted")).toBe("#7d8ba0");
    expect(carbonDecls.get("--color-border-subtle")).toBe("#1e2633");
    expect(carbonDecls.get("--color-border-prominent")).toBe("#2d384b");
    expect(carbonDecls.get("--color-primary")).toBe("#baf336");
    expect(carbonDecls.get("--color-on-primary")).toBe("#0a0d12");
    expect(carbonDecls.get("--color-secondary")).toBe("#45dfa4");
    expect(carbonDecls.get("--color-tertiary")).toBe("#93c5fd");
    expect(carbonDecls.get("--color-error")).toBe("#ffb4ab");
    expect(carbonDecls.get("--kpi-accent-glow")).toBe("rgba(186, 243, 54, 0.12)");
    expect(carbonDecls.get("--mint-accent-glow")).toBe("rgba(52, 211, 153, 0.12)");
  });

  it("restates every @theme colour token in the [data-theme] block, with the same value", () => {
    const themeColors = colorTokens(themeDecls).sort();
    const blockColors = colorTokens(carbonDecls).sort();
    expect(themeColors.length).toBeGreaterThan(10);
    expect(blockColors).toEqual(themeColors);
    for (const key of themeColors) {
      expect(carbonDecls.get(key), `${key} drifted between @theme and [data-theme]`).toBe(
        themeDecls.get(key),
      );
    }
  });

  it("ships Manrope + JetBrains Mono + Playfair Display (editorial voice)", () => {
    const fonts = [...themeDecls.keys()].filter((key) => key.startsWith("--font-"));
    expect(fonts.sort()).toEqual(["--font-editorial", "--font-mono", "--font-sans"]);
    expect(themeDecls.get("--font-sans")).toContain("--font-manrope");
    expect(themeDecls.get("--font-mono")).toContain("--font-jetbrains-mono");
    expect(themeDecls.get("--font-editorial")).toContain("--font-playfair");
    expect(LAYOUT).toContain("Manrope");
    expect(LAYOUT).toContain("JetBrains_Mono");
    expect(LAYOUT).toContain("Playfair_Display");
    expect(LAYOUT).toContain('data-theme="carbon"');
    expect(LAYOUT).not.toContain('data-theme="matrix"');
  });

  it("leaves zero legacy matrix/phosphor hex literals anywhere in src/", () => {
    const offenders = SOURCE_FILES.filter((file) => {
      const lower = readFileSync(file, "utf8").toLowerCase();
      return LEGACY_HEX.some((hex) => lower.includes(hex));
    }).map((file) => relative(ROOT, file));
    expect(offenders).toEqual([]);
  });

  it("keeps carbon hex literals out of components (only CSS-less surfaces may carry them)", () => {
    const carbonHex =
      /#(?:baf336|0a0d12|93c5fd|45dfa4|111319|f4f1ea|94a3b8|7d8ba0|1e2633|2d384b)/i;
    const offenders = SOURCE_FILES.filter(
      (file) => !CARBON_LITERAL_FILES.includes(relative(ROOT, file)),
    )
      .filter((file) => carbonHex.test(readFileSync(file, "utf8")))
      .map((file) => relative(ROOT, file));
    expect(offenders).toEqual([]);
  });
});
