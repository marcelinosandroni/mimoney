import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");
const files = readdirSync(MIGRATIONS_DIR)
  .filter((file) => file.endsWith(".sql"))
  .sort();
const migrationFile = files.find((file) => file.includes("user_ai_settings"));
if (!migrationFile) throw new Error("user_ai_settings migration not found");
const sql = readFileSync(join(MIGRATIONS_DIR, migrationFile), "utf8");

describe("user_ai_settings migration (static RLS invariants)", () => {
  it("keys the table by auth.uid() and validates provider/model/base_url/key", () => {
    expect(sql).toMatch(
      /create table public\.user_ai_settings\s*\([\s\S]*user_id uuid primary key default auth\.uid\(\) references auth\.users \(id\) on delete cascade/i,
    );
    expect(sql).toMatch(
      /provider text not null default 'opencode-go'[\s\S]*'openai-compatible'/i,
    );
    expect(sql).toMatch(
      /api_key text not null check \(length\(btrim\(api_key\)\) between 8 and 300\)/i,
    );
    expect(sql).toMatch(/btrim\(base_url\) ~ '\^https\?:\/\/\\S\+\$'/);
  });

  it("forces RLS with an owner-only policy and no permissive policy", () => {
    expect(sql).toMatch(
      /alter table public\.user_ai_settings enable row level security/i,
    );
    expect(sql).toMatch(/alter table public\.user_ai_settings force row level security/i);
    expect(sql).toMatch(
      /create policy user_ai_settings_self_all on public\.user_ai_settings[\s\S]*for all to authenticated[\s\S]*using \(user_id = auth\.uid\(\)\)[\s\S]*with check \(user_id = auth\.uid\(\)\)/i,
    );
    expect(sql).not.toMatch(/using\s*\(\s*true\s*\)/i);
    expect(sql).not.toMatch(/with\s+check\s*\(\s*true\s*\)/i);
  });

  it("revokes public/anon, grants authenticated (RLS) and service_role only", () => {
    expect(sql).toMatch(/revoke all on public\.user_ai_settings from public, anon;/i);
    expect(sql).toMatch(
      /grant select, insert, update, delete on public\.user_ai_settings to authenticated;/i,
    );
    expect(sql).toMatch(/grant all on public\.user_ai_settings to service_role;/i);
  });

  it("reuses the shared owner enforcement trigger (immutable user_id + updated_at)", () => {
    expect(sql).toMatch(
      /create trigger user_ai_settings_enforce_user_id[\s\S]*before insert or update on public\.user_ai_settings[\s\S]*execute function public\.enforce_profile_user_id\(\)/i,
    );
  });
});
