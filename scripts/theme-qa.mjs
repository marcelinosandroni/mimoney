#!/usr/bin/env node
/**
 * Theme QA — screenshots + DOM token audit for the dark-only carbon shell.
 *
 * Usage:
 *   node scripts/theme-qa.mjs [baseUrl] [outDir]
 *
 * For every route x viewport it:
 *   1. opens the page with prefers-reduced-motion, deviceScaleFactor 1
 *   2. waits for fonts and the network to settle
 *   3. writes a full-page screenshot to <outDir>/<name>-<width>.png
 *   4. walks every element and records any computed colour that is NOT on the
 *      carbon ramp (a legacy matrix/phosphor hex, or a neon-green signal)
 * then writes <outDir>/dom-audit.json and exits 1 if any violation was seen.
 *
 * The pixel-level audit of the PNGs lives in scripts/theme-audit.py.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";

const baseUrl = process.argv[2] ?? "http://localhost:3000";
const outDir = resolve(process.argv[3] ?? "docs/evidence/run-task-0.4");

const ROUTES = [
  { name: "landing", path: "/" },
  { name: "app", path: "/app" },
];
const VIEWPORTS = [
  { name: "phone", width: 390, height: 844 },
  { name: "desktop", width: 1440, height: 900 },
];

const TOKEN_HEX = [
  "#111319",
  "#0a0d12",
  "#11151c",
  "#181e27",
  "#191c21",
  "#1d2025",
  "#272a30",
  "#32353b",
  "#36393f",
  "#e1e2ea",
  "#f4f1ea",
  "#94a3b8",
  "#7d8ba0",
  "#1e2633",
  "#2d384b",
  "#8d937b",
  "#434935",
  "#baf336",
  "#a1d811",
  "#253600",
  "#45dfa4",
  "#34d399",
  "#003825",
  "#00bd85",
  "#00452e",
  "#93c5fd",
  "#003257",
  "#cce2ff",
  "#306698",
  "#ffb4ab",
  "#690005",
  "#93000a",
  "#ffdad6",
];
const LEGACY_RGB = new Set(
  [
    "#39ff7a",
    "#2fbf60",
    "#1f8040",
    "#4dffa0",
    "#030705",
    "#060d08",
    "#0a140c",
    "#0f1d12",
    "#0d1a10",
    "#0a1a0e",
    "#123d1c",
    "#0a7a2c",
    "#0b6b28",
    "#001a08",
    "#00120a",
    "#b6ffcd",
    "#c6ffdb",
    "#ff6b6b",
    "#2b0000",
  ].map((hex) => {
    const n = Number.parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255].join(",");
  }),
);
const TOKEN_RGB = new Set(
  TOKEN_HEX.map((hex) => {
    const n = Number.parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255].join(",");
  }),
);

/** Parse "rgb(r, g, b)" / "rgba(r, g, b, a)" (or comma-less) into a channel tuple. */
function parseRgb(value) {
  const m = /rgba?\(([^)]+)\)/.exec(value ?? "");
  if (!m) return null;
  const parts = m[1]
    .split(/[ ,/]+/)
    .filter(Boolean)
    .map(Number);
  if (parts.length < 3 || parts.some(Number.isNaN)) return null;
  return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
}

/** Is this rgb on the carbon ramp? Legacy matrix/phosphor hex or neon green is not. */
function classify(rgb) {
  if (!rgb || rgb.a === 0) return null;
  const key = `${rgb.r},${rgb.g},${rgb.b}`;
  if (TOKEN_RGB.has(key)) return null;
  if (LEGACY_RGB.has(key)) return `legacy matrix rgb(${key})`;
  if (rgb.g - rgb.r >= 80 && rgb.g - rgb.b >= 62 && rgb.g >= 100) {
    return `neon-green rgb(${key})`;
  }
  return null;
}

mkdirSync(outDir, { recursive: true });
mkdirSync(join(outDir, "screenshots"), { recursive: true });

const browser = await chromium.launch();
const results = [];

for (const viewport of VIEWPORTS) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => consoleErrors.push(String(err)));

  for (const route of ROUTES) {
    await page.goto(baseUrl + route.path, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForTimeout(250);

    const png = join(outDir, "screenshots", `${route.name}-${viewport.width}.png`);
    await page.screenshot({ path: png, fullPage: true });

    const audit = await page.evaluate(() => {
      const props = [
        "color",
        "backgroundColor",
        "borderTopColor",
        "borderRightColor",
        "borderBottomColor",
        "borderLeftColor",
        "outlineColor",
        "fill",
        "stroke",
      ];
      const seen = new Map();
      for (const el of document.querySelectorAll("*")) {
        const cs = getComputedStyle(el);
        for (const prop of props) {
          const value = cs[prop];
          if (!value || value === "none") continue;
          const key = `${prop}|${value}`;
          seen.set(key, (seen.get(key) ?? 0) + 1);
        }
      }
      const meta = {
        htmlTheme: document.documentElement.getAttribute("data-theme"),
        bodyBg: getComputedStyle(document.body).backgroundColor,
        bodyColor: getComputedStyle(document.body).color,
        bodyFont: getComputedStyle(document.body).fontFamily,
        fonts: [...document.fonts].map((f) => `${f.family} ${f.status}`),
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        documentHeight: document.documentElement.scrollHeight,
        elements: document.querySelectorAll("*").length,
      };
      return { seen: [...seen.entries()].map(([k, count]) => ({ k, count })), meta };
    });

    const bad = [];
    for (const { k, count } of audit.seen) {
      const value = k.split("|")[1];
      for (const rgbMatch of value.matchAll(/rgba?\([^)]+\)/g)) {
        const verdict = classify(parseRgb(rgbMatch[0]));
        if (verdict)
          bad.push({ prop: k.split("|")[0], value: rgbMatch[0], verdict, count });
      }
    }

    results.push({
      route: route.path,
      viewport: viewport.name,
      width: viewport.width,
      screenshot: png,
      consoleErrors,
      violations: bad,
      audit: audit.meta,
      distinctColours: audit.seen.length,
    });
    console.log(
      `${route.path} @${viewport.width}: ${audit.meta.elements} elements, ${audit.seen.length} distinct colour declarations, ${bad.length} violations, console errors ${consoleErrors.length}`,
    );
  }

  await context.close();
}

await browser.close();

writeFileSync(
  join(outDir, "dom-audit.json"),
  `${JSON.stringify({ baseUrl, generatedAt: new Date().toISOString(), results }, null, 2)}\n`,
);

const totalViolations = results.reduce((sum, r) => sum + r.violations.length, 0);
const totalConsole = results.reduce((sum, r) => sum + r.consoleErrors.length, 0);
console.log(
  `\nDOM audit: ${totalViolations} colour violations, ${totalConsole} console errors`,
);
if (totalViolations > 0) {
  for (const r of results) {
    for (const v of r.violations)
      console.log(`  ${r.route} @${r.width}: ${v.prop} ${v.value} -> ${v.verdict}`);
  }
}
process.exit(totalViolations > 0 ? 1 : 0);
