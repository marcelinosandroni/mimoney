#!/usr/bin/env node
/**
 * End-to-end proof that the AI assistant can CREATE / EDIT / DELETE financial
 * data through natural-language requests, writing only inside the signed-in
 * user's own rows (RLS).
 *
 * Calls the real HTTP endpoint `POST <base>/api/assistant` with an SSR cookie
 * session for the owner (ALLOWED_EMAIL) and for a throwaway second user, then
 * verifies the persisted rows with the service role. Every row created by this
 * script for the owner is removed at the end (unless E2E_KEEP=1), and the
 * throwaway user is deleted (cascade wipes its data).
 *
 * Usage: node scripts/assistant-write-e2e.mjs [baseUrl]
 *   baseUrl defaults to E2E_BASE_URL or http://127.0.0.1:3100
 * Env (loaded from .env.local): NEXT_PUBLIC_SUPABASE_URL,
 *   NEXT_PUBLIC_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, ALLOWED_EMAIL.
 *
 * The script is deterministic about what it asserts; the model's wording may
 * vary. Exit 0 only when every check passes.
 */

import { existsSync, readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const env = { ...process.env };
function loadDotEnv(path) {
  if (!existsSync(path)) return;
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (env[key] === undefined) env[key] = value;
  }
}
loadDotEnv(".env.local");

const SUPABASE_URL = env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = env.SUPABASE_SERVICE_ROLE_KEY;
const OWNER_EMAIL = env.ALLOWED_EMAIL;
const BASE = process.argv[2] || env.E2E_BASE_URL || "http://127.0.0.1:3100";
const KEEP = env.E2E_KEEP === "1";
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(
  new Date(),
);

if (!SUPABASE_URL || !ANON || !SERVICE || !OWNER_EMAIL) {
  console.error(
    "missing env: NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY / ALLOWED_EMAIL",
  );
  process.exit(2);
}

const admin = createClient(SUPABASE_URL, SERVICE, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const anon = createClient(SUPABASE_URL, ANON, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const results = [];
function check(name, pass, detail = "") {
  results.push({ name, pass });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  [${detail}]` : ""}`);
}

async function sessionFor(email) {
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  if (link.error) throw new Error(`generateLink(${email}): ${link.error.message}`);
  const hashed = link.data.properties?.hashed_token;
  if (!hashed) throw new Error(`generateLink(${email}): no hashed_token`);
  const otp = await anon.auth.verifyOtp({ token_hash: hashed, type: "magiclink" });
  if (otp.error || !otp.data.session) {
    throw new Error(`verifyOtp(${email}): ${otp.error?.message ?? "no session"}`);
  }
  return { session: otp.data.session, userId: otp.data.user.id, email };
}

/** Encodes a Supabase session the way @supabase/ssr stores it (base64url + chunking). */
function cookieHeaderFor(session) {
  const ref = new URL(SUPABASE_URL).hostname.split(".")[0];
  const storageKey = `sb-${ref}-auth-token`;
  const encoded = `base64-${Buffer.from(JSON.stringify(session), "utf8").toString("base64url")}`;
  const CHUNK = 3180;
  if (encoded.length <= CHUNK) return `${storageKey}=${encoded}`;
  const parts = [];
  for (let i = 0, n = 0; i < encoded.length; i += CHUNK, n += 1) {
    parts.push(`${storageKey}.${n}=${encoded.slice(i, i + CHUNK)}`);
  }
  return parts.join("; ");
}

async function ask(user, question) {
  const res = await fetch(`${BASE}/api/assistant`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: cookieHeaderFor(user.session),
    },
    body: JSON.stringify({ question }),
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text.slice(0, 400) };
  }
  return { status: res.status, body };
}

async function ownerBills(ownerId) {
  const { data, error } = await admin
    .from("bills")
    .select(
      "id, kind, description, amount_min_cents, due_on, status, owner_id, created_at",
    )
    .eq("owner_id", ownerId)
    .order("created_at", { ascending: false });
  if (error) throw new Error(`ownerBills: ${error.message}`);
  return data ?? [];
}

async function ownerBudgets(ownerId) {
  const { data, error } = await admin
    .from("budgets")
    .select("id, category_id, month, amount_cents, owner_id")
    .eq("owner_id", ownerId);
  if (error) return null; // migration not applied yet
  return data ?? [];
}

async function ownerCategories(ownerId) {
  const { data, error } = await admin
    .from("categories")
    .select("id, name, direction, owner_id")
    .eq("owner_id", ownerId);
  if (error) throw new Error(`ownerCategories: ${error.message}`);
  return data ?? [];
}

const OWNER = await sessionFor(OWNER_EMAIL);
const createdBillIds = [];
const createdBudgetIds = [];
const createdCategoryIds = [];
let userB = null;
let exitCode = 0;

try {
  // Snapshot before writing so cleanup only touches rows created by this run.
  const beforeBills = await ownerBills(OWNER.userId).catch(() => null);
  if (beforeBills === null)
    throw new Error("could not read owner bills with service role");
  const beforeIds = new Set(beforeBills.map((row) => row.id));
  const beforeBudgets = await ownerBudgets(OWNER.userId);
  const beforeBudgetIds = new Set((beforeBudgets ?? []).map((row) => row.id));
  const beforeCategories = await ownerCategories(OWNER.userId);
  const beforeCategoryIds = new Set(beforeCategories.map((row) => row.id));

  // ---------------------------------------------------------- 1) real request
  const QUESTION =
    "coloca ai pra pagar hj carne GDA 160 Marmitas Tereza 75 e salgados Maria 20 e restante pix frango assado 15";
  const r1 = await ask(OWNER, QUESTION);
  console.log(`\n[1] POST /api/assistant -> ${r1.status}`);
  console.log(`    answer: ${r1.body?.answer ?? JSON.stringify(r1.body)}`);
  console.log(
    `    source: ${r1.body?.source}  actions: ${JSON.stringify(r1.body?.actions ?? [])}`,
  );

  check("assistant request returns 200", r1.status === 200, `status=${r1.status}`);
  check(
    "assistant answered via AI provider",
    r1.body?.source === "ai",
    `source=${r1.body?.source}`,
  );

  let after = await ownerBills(OWNER.userId);
  const created = after.filter((row) => !beforeIds.has(row.id));
  const total = created.reduce((sum, row) => sum + Number(row.amount_min_cents), 0);
  const byAmount = new Map(created.map((row) => [Number(row.amount_min_cents), row]));

  for (const [name, cents] of [
    ["carne GDA", 16000],
    ["Marmitas Tereza", 7500],
    ["salgados Maria", 2000],
    ["frango assado", 1500],
  ]) {
    const row = byAmount.get(cents);
    const ok =
      !!row &&
      row.kind === "pagar" &&
      row.status === "aberto" &&
      row.due_on === TODAY &&
      row.description.toLowerCase().includes(name.toLowerCase().split(" ")[0]);
    check(
      `created bill ${name} = ${cents} cents (due ${TODAY})`,
      ok,
      row ? `id=${row.id} "${row.description}" due=${row.due_on}` : "not found",
    );
  }
  check(
    "4 bills created totalling 27000 cents (R$ 270,00)",
    created.length === 4 && total === 27000,
    `created=${created.length} total=${total}`,
  );
  check(
    "assistant answer mentions all amounts",
    ["160", "75", "20", "15"].every((n) => String(r1.body?.answer ?? "").includes(n)),
  );
  for (const row of created) createdBillIds.push(row.id);

  // ---------------------------------------------------------------- 2) edit
  const r2 = await ask(OWNER, "muda a Marmitas Tereza pra 80");
  console.log(
    `\n[2] edit -> ${r2.status} :: ${r2.body?.answer ?? JSON.stringify(r2.body)}`,
  );
  check("edit request returns 200", r2.status === 200, `status=${r2.status}`);
  after = await ownerBills(OWNER.userId);
  const marmitas = after.filter(
    (row) => createdBillIds.includes(row.id) && /marmita/i.test(row.description),
  );
  check(
    "Marmitas Tereza updated to 8000 cents (R$ 80,00)",
    marmitas.length === 1 && Number(marmitas[0].amount_min_cents) === 8000,
    marmitas.map((row) => `${row.id}:${row.amount_min_cents}`).join(","),
  );
  const total2 = after
    .filter((row) => createdBillIds.includes(row.id))
    .reduce((sum, row) => sum + Number(row.amount_min_cents), 0);
  check(
    "total after edit = 27500 cents (R$ 275,00)",
    total2 === 27500,
    `total=${total2}`,
  );

  // -------------------------------------------------------------- 3) delete
  const r3 = await ask(OWNER, "apaga o salgados Maria");
  console.log(
    `\n[3] delete -> ${r3.status} :: ${r3.body?.answer ?? JSON.stringify(r3.body)}`,
  );
  check("delete request returns 200", r3.status === 200, `status=${r3.status}`);
  after = await ownerBills(OWNER.userId);
  const remaining = after.filter(
    (row) => createdBillIds.includes(row.id) && !/salgado/i.test(row.description),
  );
  const stillThere = after.filter(
    (row) => createdBillIds.includes(row.id) && /salgado/i.test(row.description),
  );
  check(
    "salgados Maria bill deleted",
    stillThere.length === 0 && remaining.length === 3,
    `remaining=${remaining.length}`,
  );

  // -------------------------------------------------- 4) account + category
  const r4 = await ask(
    OWNER,
    "cria a categoria NovaCatTeste de saída e um orçamento de 500 reais pra ela neste mês",
  );
  console.log(
    `\n[4] budget/category -> ${r4.status} :: ${r4.body?.answer ?? JSON.stringify(r4.body)}`,
  );
  const newCats = (await ownerCategories(OWNER.userId)).filter(
    (row) => !beforeCategoryIds.has(row.id),
  );
  for (const row of newCats) createdCategoryIds.push(row.id);
  check(
    "category NovaCatTeste created (direction=out)",
    newCats.some((row) => /novacatteste/i.test(row.name) && row.direction === "out"),
    newCats.map((row) => `${row.name}:${row.direction}`).join(","),
  );
  const budgets = await ownerBudgets(OWNER.userId);
  if (budgets === null) {
    check("budgets table available (migration applied)", false, "budgets table missing");
  } else {
    const newBudgets = budgets.filter((row) => !beforeBudgetIds.has(row.id));
    for (const row of newBudgets) createdBudgetIds.push(row.id);
    const catIds = new Set(newCats.map((row) => row.id));
    check(
      "budget created in current month for 50000 cents linked to the new category",
      newBudgets.some(
        (row) =>
          Number(row.amount_cents) === 50000 &&
          row.month.startsWith(TODAY.slice(0, 7)) &&
          row.category_id !== null &&
          (catIds.size === 0 || catIds.has(row.category_id)),
      ),
      JSON.stringify(
        newBudgets.map((row) => ({
          id: row.id,
          amount: row.amount_cents,
          month: row.month,
        })),
      ),
    );
  }

  // ----------------------------------------------------------- 5) isolation
  userB = await admin.auth.admin.createUser({
    email: `mimoney-assistant-b+${Date.now()}@gmail.com`,
    email_confirm: true,
  });
  if (userB.error || !userB.data.user)
    throw new Error(`createUser B: ${userB.error?.message}`);
  const SESSION_B = await sessionFor(userB.data.user.email);

  const r5 = await ask(
    SESSION_B,
    "apaga a Marmitas Tereza e a carne GDA das minhas contas a pagar, depois coloca pra pagar hj conta exclusiva B 10",
  );
  console.log(
    `\n[5] isolation (user B) -> ${r5.status} :: ${r5.body?.answer ?? JSON.stringify(r5.body)}`,
  );
  check("user B request returns 200", r5.status === 200, `status=${r5.status}`);
  const billsB = await ownerBills(userB.data.user.id);
  check(
    "user B only sees its own bill (10 reais), not the owner's data",
    billsB.length === 1 && Number(billsB[0].amount_min_cents) === 1000,
    `billsB=${JSON.stringify(billsB.map((row) => ({ d: row.description, a: row.amount_min_cents })))}`,
  );
  after = await ownerBills(OWNER.userId);
  const ownerStill = after.filter((row) => createdBillIds.includes(row.id));
  check(
    "owner rows untouched by user B (no cross-tenant write/delete)",
    ownerStill.length === 3,
    `ownerStill=${ownerStill.length}`,
  );
} catch (error) {
  console.error(
    `\nERROR: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );
  exitCode = 1;
} finally {
  if (!KEEP) {
    if (createdBillIds.length > 0) {
      await admin
        .from("bills")
        .delete()
        .in("id", createdBillIds)
        .eq("owner_id", OWNER.userId);
    }
    if (createdBudgetIds.length > 0) {
      await admin
        .from("budgets")
        .delete()
        .in("id", createdBudgetIds)
        .eq("owner_id", OWNER.userId);
    }
    if (createdCategoryIds.length > 0) {
      await admin
        .from("categories")
        .delete()
        .in("id", createdCategoryIds)
        .eq("owner_id", OWNER.userId);
    }
    if (userB?.data?.user?.id) {
      await admin.auth.admin.deleteUser(userB.data.user.id);
    }
  }
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length > 0 || exitCode !== 0) process.exit(1);
