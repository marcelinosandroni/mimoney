import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SRC = join(ROOT, "src");
const THEME_CSS = readFileSync(join(SRC, "app/theme.css"), "utf8");
const LAYOUT = readFileSync(join(SRC, "app/layout.tsx"), "utf8");

const HEX = /#[0-9a-fA-F]{6}\b/g;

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
const matrixBody = dataBlocks[0]?.[2] ?? "";

const themeDecls = declarations(themeBlock);
const matrixDecls = declarations(matrixBody);

const colorTokens = (decls: Map<string, string>) =>
  [...decls.keys()].filter((key) => /^--(color-[\w-]+|kpi-|mint-)/.test(key));

function rgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

describe("matrix theme tokens", () => {
  it('ships exactly one palette: [data-theme="matrix"], dark only', () => {
    expect(dataBlocks.map((block) => block[1])).toEqual(["matrix"]);
    expect(THEME_CSS).not.toMatch(/carbon|phosphor/i);
  });

  it("pins the required token values from the portfolio", () => {
    expect(matrixDecls.get("--color-surface-base")).toBe("#000000");
    expect(matrixDecls.get("--color-text-primary")).toBe("#39ff7a");
    expect(matrixDecls.get("--color-text-secondary")).toBe("#2fbf60");
    expect(matrixDecls.get("--color-text-muted")).toBe("#1f8040");
    expect(matrixDecls.get("--color-error")).toBe("#ff6b6b");
  });

  it("restates every @theme colour token in the [data-theme] block, with the same value", () => {
    const themeColors = colorTokens(themeDecls).sort();
    const blockColors = colorTokens(matrixDecls).sort();
    expect(themeColors.length).toBeGreaterThan(10);
    expect(blockColors).toEqual(themeColors);
    for (const key of themeColors) {
      expect(matrixDecls.get(key), `${key} drifted between @theme and [data-theme]`).toBe(
        themeDecls.get(key),
      );
    }
  });

  it("has zero blue in the ramp: no token hex is blue-dominant", () => {
    for (const [key, value] of matrixDecls) {
      if (!/^--color-/.test(key)) continue;
      for (const hex of value.match(HEX) ?? []) {
        const [r, g, b] = rgb(hex);
        // Blue-dominant means the blue channel beats green — the Matrix ramp is
        // black + phosphor green + red, so green is the only hue that may lead.
        expect(b, `${key} ${hex} leaks blue (r=${r} g=${g} b=${b})`).toBeLessThanOrEqual(
          g,
        );
      }
    }
  });

  it("ships only Manrope + JetBrains Mono", () => {
    const fonts = [...themeDecls.keys()].filter((key) => key.startsWith("--font-"));
    expect(fonts.sort()).toEqual(["--font-mono", "--font-sans"]);
    expect(themeDecls.get("--font-sans")).toContain("--font-manrope");
    expect(themeDecls.get("--font-mono")).toContain("--font-jetbrains-mono");
    expect(LAYOUT).toContain("Manrope");
    expect(LAYOUT).toContain("JetBrains_Mono");
    expect(LAYOUT).not.toMatch(/Playfair|Inter|Geist/);
    expect(LAYOUT).toContain('data-theme="matrix"');
  });

  it("leaves no legacy palette literal anywhere in src/", () => {
    const legacy = /#baf336|#0a0d12|#93c5fd|#45dfa4|#111319/i;
    const offenders = walk(SRC)
      .filter((file) => /\.(tsx?|css|svg)$/.test(file))
      .filter((file) => legacy.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
});
