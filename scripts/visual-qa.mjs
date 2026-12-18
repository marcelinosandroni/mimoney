#!/usr/bin/env node
/**
 * Visual QA — authenticated 390x844 / 1440x900 sweep across every screen.
 *
 * Usage:
 *   node scripts/visual-qa.mjs [baseUrl] [printsDir]
 *
 * Signs in with a real Supabase magic link (admin.generateLink + /auth/callback,
 * same path as tests/e2e/dashboard.spec.ts — no forged cookie), then for each
 * route x viewport:
 *   - writes a full-page screenshot to <printsDir>/mimoney-<route>-<width>.png
 *   - asserts no horizontal overflow (scrollWidth <= innerWidth)
 *   - audits every computed colour: no legacy matrix/phosphor hex and no
 *     neon-green signal (g-r >= 80 && g-b >= 62 && g >= 100 — the old phosphor
 *     ramp) — carbon's lime (#baf336, g-r=57) and mint (#45dfa4, g-b=59) stay
 *     under both thresholds, so a hit is residue from the old theme
 *   - checks text contrast (WCAG AA) and, on mobile, that tap targets are >= 44px
 *   - audits the PNG pixels too (UA-painted glyphs never show up in
 *     getComputedStyle): flags white (min >= 240), pure black (0,0,0 — the old
 *     matrix ground) and neon green (the predicate above) — the ways a colour
 *     can sit outside the carbon ramp
 * Writes docs/evidence/visual-qa/report.json and exits 1 on any hard violation.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { chromium } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

const ROOT = resolve(new URL("..", import.meta.url).pathname);
const baseUrl = process.argv[2] ?? "http://localhost:3100";
const printsDir = resolve(process.argv[3] ?? "/home/ec2-user/.hermes/shared/prints");
const evidenceDir = resolve(ROOT, "docs/evidence/visual-qa");
const repoShotsDir = resolve(ROOT, "docs/screenshots/visual-qa");
mkdirSync(printsDir, { recursive: true });
mkdirSync(evidenceDir, { recursive: true });
mkdirSync(repoShotsDir, { recursive: true });

const ROUTES = [
  { name: "dashboard", path: "/" },
  { name: "lancamentos", path: "/lancamentos" },
  { name: "previsao", path: "/previsao" },
  { name: "salario", path: "/salario" },
  { name: "contas", path: "/contas" },
  { name: "importar", path: "/importar" },
  { name: "config", path: "/config" },
];
const VIEWPORTS = [
  { name: "mobile", width: 390, height: 844, mobile: true },
  { name: "desktop", width: 1440, height: 900, mobile: false },
];

/*
 * The carbon palette — verbatim from src/app/theme.css / the kit master
 * ~/sdd-ai-stack/themes/carbon/tokens.css. Slate ground, warm off-white text,
 * lime signal, mint status, slate-blue taxonomy, red error.
 */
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
const TOKEN_RGB = new Set(
  TOKEN_HEX.map((hex) => {
    const n = Number.parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255].join(",");
  }),
);

/* The palettes this app no longer ships: any computed colour equal to one of
   these is a hard failure, not a warning. */
const LEGACY_HEX = [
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
  "#2b0000",
  "#ff6b6b",
];
const LEGACY_RGB = new Set(
  LEGACY_HEX.map((hex) => {
    const n = Number.parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255].join(",");
  }),
);

function loadEnv() {
  const file = join(ROOT, ".env.local");
  if (!existsSync(file)) throw new Error("missing .env.local");
  const values = new Map();
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m?.[1]) values.set(m[1], (m[2] ?? "").trim().replace(/^["']|["']$/g, ""));
  }
  return {
    url: values.get("NEXT_PUBLIC_SUPABASE_URL"),
    serviceKey: values.get("SUPABASE_SERVICE_ROLE_KEY"),
    email: values.get("ALLOWED_EMAIL"),
  };
}

const env = loadEnv();
if (!env.url || !env.serviceKey || !env.email) throw new Error("incomplete .env.local");

async function magicLinkHash() {
  const admin = createClient(env.url, env.serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await admin.auth.admin.generateLink({
    type: "magiclink",
    email: env.email,
    options: { redirectTo: `${baseUrl}/auth/callback?next=%2F` },
  });
  if (error) throw error;
  const hash = data?.properties?.hashed_token;
  if (!hash) throw new Error("no hashed_token");
  return hash;
}

/**
 * Minimal 8-bit RGB/RGBA non-interlaced PNG decoder (Playwright's output) +
 * off-ramp pixel audit. Antialiased blends of ramp colours keep blue as the
 * lowest channel (green-dominant: g >= r, b; error red: r > g > b), so a
 * neutral grey is only possible when b is not the minimum — that is the exact
 * predicate used here.
 */
function decodePng(buffer) {
  let pos = 8;
  let width = 0;
  let height = 0;
  let bpp = 4;
  const idat = [];
  while (pos < buffer.length) {
    const len = buffer.readUInt32BE(pos);
    const type = buffer.toString("ascii", pos + 4, pos + 8);
    const data = buffer.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const bitDepth = data[8];
      const colorType = data[9];
      const interlace = data[12];
      if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || interlace !== 0) {
        throw new Error(
          `unsupported PNG: depth=${bitDepth} type=${colorType} interlace=${interlace}`,
        );
      }
      bpp = colorType === 6 ? 4 : 3;
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (ft === 1) v = (v + a) & 255;
      else if (ft === 2) v = (v + b) & 255;
      else if (ft === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (ft === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      } else if (ft !== 0) {
        throw new Error(`unsupported PNG filter ${ft}`);
      }
      cur[x] = v;
    }
    prev = cur;
  }
  return { width, height, bpp, data: out };
}

function pixelAudit(file) {
  const { width, height, bpp, data } = decodePng(readFileSync(file));
  let white = 0;
  let black = 0;
  let neon = 0;
  for (let i = 0; i < data.length; i += bpp) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (Math.min(r, g, b) >= 240) white++;
    else if (r === 0 && g === 0 && b === 0) black++;
    // The old phosphor signal: green leads red by 80+ and blue by 62+.
    // Carbon lime (g-r=57) and mint (g-b=59) sit below both, so this only
    // fires on matrix-green residue (39ff7a: 198/133, 2fbf60: 144/95, ...).
    else if (g - r >= 80 && g - b >= 62 && g >= 100) neon++;
  }
  return { width, height, pixels: width * height, white, black, neon };
}

const browser = await chromium.launch();
const report = {
  baseUrl,
  generatedAt: new Date().toISOString(),
  routes: [],
  totalFindings: 0,
};

for (const vp of VIEWPORTS) {
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: 1,
    colorScheme: "dark",
    reducedMotion: "reduce",
    hasTouch: vp.mobile,
  });
  const page = await context.newPage();
  const consoleErrors = [];
  const badResponses = [];
  page.on("response", (r) => {
    if (r.status() >= 400) badResponses.push(`${r.status()} ${r.url()}`);
  });
  page.on("console", (m) => {
    if (m.type() === "error") {
      const loc = m.location();
      consoleErrors.push(`${m.text()} @ ${loc.url || "?"}`);
    }
  });
  page.on("pageerror", (e) => consoleErrors.push(String(e)));

  const hash = await magicLinkHash();
  await page.goto(
    `${baseUrl}/auth/callback?token_hash=${encodeURIComponent(hash)}&type=magiclink&next=%2F`,
  );
  await page.waitForLoadState("networkidle");
  if (!/\/$/.test(new URL(page.url()).pathname)) {
    throw new Error(`login failed, landed on ${page.url()}`);
  }

  for (const route of ROUTES) {
    consoleErrors.length = 0;
    badResponses.length = 0;
    await page.goto(`${baseUrl}${route.path}`, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForTimeout(300);

    const base = `mimoney-${route.name}-${vp.width}.png`;
    const shot = join(printsDir, base);
    await page.screenshot({ path: shot, fullPage: true });
    const repoShot = join(repoShotsDir, base);
    copyFileSync(shot, repoShot);
    const pixels = pixelAudit(shot);

    const audit = await page.evaluate(
      ({ tokenRgbArr, legacyRgbArr }) => {
        const tokenSet = new Set(tokenRgbArr);
        const legacySet = new Set(legacyRgbArr);
        const parse = (value) => {
          const m = /rgba?\(([^)]+)\)/.exec(value ?? "");
          if (!m) return null;
          const p = m[1]
            .split(/[ ,/]+/)
            .filter(Boolean)
            .map(Number);
          if (p.length < 3 || p.some(Number.isNaN)) return null;
          return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
        };
        const blend = (fg, bg) => ({
          r: fg.r * fg.a + bg.r * (1 - fg.a),
          g: fg.g * fg.a + bg.g * (1 - fg.a),
          b: fg.b * fg.a + bg.b * (1 - fg.a),
        });
        const lum = ({ r, g, b }) => {
          const f = (v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const ratio = (a, b) => {
          const l1 = lum(a);
          const l2 = lum(b);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };
        const visible = (el) => {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return (
            r.width > 1 &&
            r.height > 1 &&
            cs.visibility !== "hidden" &&
            cs.display !== "none"
          );
        };
        const doc = document.documentElement;

        const colorProps = [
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

        const blueViolations = new Map();
        const neutralAdvisories = new Map();
        const contrastFindings = [];
        const smallTargets = [];
        const smallText = [];

        const effectiveBg = (el) => {
          let acc = { r: 0, g: 0, b: 0 };
          const chain = [];
          let cur = el;
          while (cur) {
            chain.push(cur);
            cur = cur.parentElement;
          }
          chain.reverse();
          for (const node of chain) {
            const c = parse(getComputedStyle(node).backgroundColor);
            if (c && c.a > 0) acc = blend(c, acc);
          }
          return acc;
        };

        for (const el of document.querySelectorAll("*")) {
          if (!visible(el)) continue;
          const cs = getComputedStyle(el);
          for (const prop of colorProps) {
            const value = cs[prop];
            if (!value || value === "none") continue;
            for (const m of value.matchAll(/rgba?\([^)]+\)/g)) {
              const c = parse(m[0]);
              if (!c || c.a === 0) continue;
              const key = `${c.r},${c.g},${c.b}`;
              const neonGreen = c.g - c.r >= 80 && c.g - c.b >= 62 && c.g >= 100;
              if (legacySet.has(key) || neonGreen) {
                const k = `${prop}|${key}`;
                blueViolations.set(k, (blueViolations.get(k) ?? 0) + 1);
              } else if (
                !tokenSet.has(key) &&
                Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) <= 6 &&
                Math.min(c.r, c.g, c.b) > 16
              ) {
                const k = `${prop}|${key}`;
                neutralAdvisories.set(k, (neutralAdvisories.get(k) ?? 0) + 1);
              }
            }
          }

          // Text: leaves with visible text
          if (el.children.length === 0) {
            const text = (el.textContent ?? "").trim();
            if (text) {
              const fg = parse(cs.color);
              const size = Number.parseFloat(cs.fontSize);
              if (
                fg &&
                fg.a > 0 &&
                size < 13 &&
                !/label-mono|field-label|btn-ghost|chip/.test(el.className)
              ) {
                smallText.push(
                  `${el.tagName}.${String(el.className).slice(0, 40)} ${size}px`,
                );
              }
              if (fg && fg.a > 0) {
                const bg = effectiveBg(el);
                const fgBlended = blend(fg, bg);
                const cr = ratio(fgBlended, bg);
                const bold = Number(cs.fontWeight) >= 700;
                const large = size >= 24 || (bold && size >= 18.66);
                const min = large ? 3 : 4.5;
                if (cr < min) {
                  contrastFindings.push({
                    text: text.slice(0, 40),
                    selector: `${el.tagName}.${String(el.className).slice(0, 48)}`,
                    color: cs.color,
                    bg: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`,
                    fontSize: size,
                    contrast: Number(cr.toFixed(2)),
                    required: min,
                  });
                }
              }
            }
          }
        }

        for (const el of document.querySelectorAll(
          "a, button, summary, input, select, textarea",
        )) {
          if (!visible(el)) continue;
          if (
            el.tagName === "INPUT" &&
            ["hidden"].includes(el.getAttribute("type") ?? "")
          )
            continue;
          const r = el.getBoundingClientRect();
          // Skip inline links inside running text (WCAG 2.5.8 exemption)
          if (el.tagName === "A" && el.classList.contains("tap-target-inline")) continue;
          if (r.width < 44 || r.height < 44) {
            smallTargets.push({
              tag: el.tagName,
              text: (el.textContent ?? el.getAttribute("aria-label") ?? "")
                .trim()
                .slice(0, 30),
              w: Math.round(r.width),
              h: Math.round(r.height),
            });
          }
        }

        const clipped = (el) => {
          let c = el.parentElement;
          while (c) {
            const cs = getComputedStyle(c);
            if (/(auto|scroll|hidden|clip)/.test(cs.overflowX)) return true;
            c = c.parentElement;
          }
          return false;
        };
        const offenders = [...document.querySelectorAll("*")]
          .filter(
            (el) =>
              el.getBoundingClientRect().right > doc.clientWidth + 1 && !clipped(el),
          )
          .map((el) => `${el.tagName}.${String(el.className).slice(0, 60)}`)
          .slice(0, 8);

        return {
          title: document.title,
          scrollWidth: doc.scrollWidth,
          clientWidth: doc.clientWidth,
          innerWidth: window.innerWidth,
          offenders,
          blueViolations: [...blueViolations.entries()].map(([k, n]) => ({ k, n })),
          neutralAdvisories: [...neutralAdvisories.entries()].map(([k, n]) => ({ k, n })),
          contrastFindings: contrastFindings.slice(0, 30),
          contrastCount: contrastFindings.length,
          smallTargets: smallTargets.slice(0, 30),
          smallTargetsCount: smallTargets.length,
          smallText,
          elements: document.querySelectorAll("*").length,
        };
      },
      { tokenRgbArr: [...TOKEN_RGB], legacyRgbArr: [...LEGACY_RGB] },
    );

    const overflow = audit.scrollWidth > audit.innerWidth;
    const entry = {
      route: route.path,
      name: route.name,
      viewport: vp.width,
      screenshot: shot,
      screenshotRepo: relative(ROOT, repoShot),
      overflow,
      ...audit,
      pixelAudit: pixels,
      consoleErrors: [...consoleErrors],
      badResponses: [...badResponses],
    };
    report.routes.push(entry);
    const hard =
      (overflow ? 1 : 0) +
      audit.blueViolations.length +
      entry.consoleErrors.length +
      pixels.white +
      pixels.black +
      pixels.neon;
    report.totalFindings += hard;
    console.log(
      `${route.path} @${vp.width}: overflow=${overflow} offRamp=${audit.blueViolations.length} neutral=${audit.neutralAdvisories.length} contrast=${audit.contrastCount} smallTargets=${audit.smallTargetsCount} px(white=${pixels.white},black=${pixels.black},neon=${pixels.neon}) console=${entry.consoleErrors.length}`,
    );
  }
  await context.close();
}

await browser.close();
writeFileSync(join(evidenceDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(`\nTotal hard findings: ${report.totalFindings}`);
process.exit(report.totalFindings > 0 ? 1 : 0);
