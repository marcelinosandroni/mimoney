import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");
const files = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort();
const sql = files.map((f) => readFileSync(join(MIGRATIONS_DIR, f), "utf8")).join("\n");
const lastFile = files.at(-1) ?? "";
// The multiuser isolation migration is not necessarily the newest file: later
// features add their own migrations. Fetch it by name so those assertions keep
// checking the migration that introduced them.
const isolationSql = readFileSync(
  join(MIGRATIONS_DIR, files.find((f) => f.includes("multiuser_isolation")) ?? lastFile),
  "utf8",
);

describe("RLS policy invariants (static)", () => {
  it("has no permissive `using (true)` / `with check (true)` policy", () => {
    expect(sql).not.toMatch(/using\s*\(\s*true\s*\)/i);
    expect(sql).not.toMatch(/with\s+check\s*\(\s*true\s*\)/i);
  });

  it("every data table has an owner-scoped policy using owner_id = auth.uid()", () => {
    // Core tables get `<table>_owner_all` from the dynamic loop in rls.sql.
    const looped =
      sql.match(/owner_tables constant text\[\] := array\[([\s\S]*?)\];/)?.[1] ?? "";
    for (const table of [
      "accounts",
      "categories",
      "transactions",
      "bills",
      "transfers",
      "import_batches",
      "payroll_settings",
      "payroll_runs",
    ]) {
      expect(looped, table).toContain(`'${table}'`);
    }
    expect(sql).toContain("using (owner_id = auth.uid() and public.is_owner())");
    expect(sql).toContain("with check (owner_id = auth.uid() and public.is_owner())");

    // mcp_tokens / mcp_idempotency / audit_log declare literal policies.
    for (const table of ["mcp_tokens", "mcp_idempotency", "audit_log"]) {
      const re = new RegExp(
        `create policy [a-z_]+ on public\\.${table}[\\s\\S]{0,400}?owner_id = auth\\.uid\\(\\)`,
        "i",
      );
      expect(sql, table).toMatch(re);
    }
  });

  it("the latest is_owner() definition accepts any authenticated user (no allowlist)", () => {
    const defs = [
      ...sql.matchAll(/create or replace function public\.is_owner\(\)[\s\S]*?\$\$;/gi),
    ];
    expect(defs.length).toBeGreaterThan(0);
    const latest = defs.at(-1)?.[0] ?? "";
    expect(latest).toMatch(/auth\.uid\(\)\s+is\s+not\s+null/);
    expect(latest).not.toMatch(/allowed_emails/);
    expect(latest).not.toMatch(/is_allowed_email/);
  });

  it("keeps uniqueness per owner (bills PK, transactions.external_hash)", () => {
    expect(isolationSql).toMatch(/primary key \(owner_id, id\)/i);
    expect(isolationSql).toMatch(
      /drop constraint if exists transactions_external_hash_key/i,
    );
    expect(isolationSql).toMatch(
      /unique index[\s\S]*transactions \(owner_id, external_hash\)/i,
    );
  });

  it("guards cross-tenant foreign references with triggers", () => {
    for (const trigger of [
      "transactions_enforce_owner_refs",
      "bills_enforce_owner_refs",
      "transfers_enforce_owner_refs",
    ]) {
      expect(isolationSql).toContain(trigger);
    }
  });

  it("revokes TRUNCATE (RLS-bypassing) from authenticated", () => {
    expect(isolationSql).toMatch(/revoke truncate[^;]*from authenticated/i);
  });
});
