import { createHash } from "node:crypto";
import { type Dirent, readdirSync, readFileSync, realpathSync } from "node:fs";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const FIXTURES_DIR = resolve(REPO_ROOT, "tests/fixtures/financeiro");
const SHA256SUMS_PATH = resolve(FIXTURES_DIR, "SHA256SUMS");
const SELF_PATH = realpathSync(fileURLToPath(import.meta.url));

const FIXTURE_FILES = [
  "extrato-2026-12.csv",
  "extrato-2026-alelo.csv",
  "contas.csv",
  "saldos.json",
] as const;

// Host paths that must never leak into application code or tests.
// Built from fragments so this file never matches its own guard.
const FORBIDDEN_NEEDLES = [
  "/home/ec2-user/" + "financeiro",
  "~/" + "financeiro",
  "$HOME/" + "financeiro",
];
const SCAN_DIRS = ["src", "tests"];
const SCAN_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".sql",
  ".css",
  ".html",
  ".sh",
  ".yml",
  ".yaml",
]);

type SourceFile = { path: string; content: string };

function sha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function parseSha256Sums(raw: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(trimmed);
    const hash = match?.[1];
    const name = match?.[2];
    if (!hash || !name) throw new Error(`SHA256SUMS line malformed: ${line}`);
    entries.set(name.trim(), hash);
  }
  return entries;
}

function walk(dir: string, out: string[] = []): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".next") continue;
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.isFile() && SCAN_EXTENSIONS.has(extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function collectSources(): SourceFile[] {
  const files: SourceFile[] = [];
  for (const dir of SCAN_DIRS) {
    for (const full of walk(resolve(REPO_ROOT, dir))) {
      let real: string;
      try {
        real = realpathSync(full);
      } catch {
        real = full;
      }
      if (real === SELF_PATH) continue;
      files.push({ path: real, content: readFileSync(real, "utf8") });
    }
  }
  return files;
}

function findHostReferences(files: SourceFile[]): string[] {
  const hits: string[] = [];
  for (const file of files) {
    for (const needle of FORBIDDEN_NEEDLES) {
      if (file.content.includes(needle)) {
        hits.push(`${file.path} -> ${needle}`);
      }
    }
  }
  return hits;
}

describe("financeiro fixtures", () => {
  it("ships exactly the four expected fixture files", () => {
    const listed = [
      ...parseSha256Sums(readFileSync(SHA256SUMS_PATH, "utf8")).keys(),
    ].sort();
    expect(listed).toEqual([...FIXTURE_FILES].sort());
  });

  it("SHA256SUMS uses the canonical sha256sum format", () => {
    const lines = readFileSync(SHA256SUMS_PATH, "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0);
    expect(lines).toHaveLength(FIXTURE_FILES.length);
    for (const line of lines) {
      expect(line).toMatch(/^[0-9a-f]{64} {2}[A-Za-z0-9._-]+$/);
    }
  });

  it.each(FIXTURE_FILES)("matches the sha256 recorded for %s", (name) => {
    const expected = parseSha256Sums(readFileSync(SHA256SUMS_PATH, "utf8")).get(name);
    if (!expected) throw new Error(`missing sha256 for ${name}`);
    expect(sha256(resolve(FIXTURES_DIR, name))).toBe(expected);
  });

  it("hashes 4/4 fixtures", () => {
    const sums = parseSha256Sums(readFileSync(SHA256SUMS_PATH, "utf8"));
    const checked = FIXTURE_FILES.filter(
      (name) => sums.get(name) === sha256(resolve(FIXTURES_DIR, name)),
    );
    expect(checked).toHaveLength(4);
  });
});

describe("host path guard", () => {
  it("flags synthetic references to the host financeiro directory", () => {
    const violations = findHostReferences([
      { path: "src/leak.ts", content: `const dir = "${FORBIDDEN_NEEDLES[0]}";` },
      { path: "tests/leak.test.ts", content: `const dir = "${FORBIDDEN_NEEDLES[1]}";` },
      { path: "src/ok.ts", content: 'const dir = "tests/fixtures/financeiro";' },
    ]);
    expect(violations).toHaveLength(2);
  });

  it("does not flag relative fixture paths", () => {
    expect(
      findHostReferences([
        { path: "tests/x.test.ts", content: 'readFixture("tests/fixtures/financeiro")' },
      ]),
    ).toEqual([]);
  });

  it("never references the host financeiro directory from src/ or tests/", () => {
    const files = collectSources();
    expect(files.length).toBeGreaterThan(10);
    expect(findHostReferences(files)).toEqual([]);
  });
});
