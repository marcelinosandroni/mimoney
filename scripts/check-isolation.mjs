#!/usr/bin/env node
/**
 * Multiuser isolation proof (TASK-9.1).
 *
 * Proves, against a real Supabase project, that a second authenticated user
 * (a throwaway test e-mail created through the admin API, session obtained via
 * admin `generateLink` + `verifyOtp` — no e-mail is sent and the owner's
 * login/session is untouched):
 *
 *   1. starts with ZERO rows of the owner's data on every table;
 *   2. cannot read/update/delete an owner row by id (0 rows / 403);
 *   3. cannot insert a row with the owner's `owner_id` (trigger/RLS rejects);
 *   4. can insert its OWN rows (no `owner_id` → defaults to auth.uid());
 *   5. the owner cannot see the second user's rows (and owner counts stay
 *      identical);
 *   6. cannot attach its own transaction to the owner's account (owner-ref
 *      trigger rejects).
 *
 * Every row created by the probe is removed at the end: the throwaway user is
 * deleted through the admin API (`auth.users` FK cascade wipes its data) and
 * the owner's data is never written to.
 *
 * Env: NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY,
 *      SUPABASE_SERVICE_ROLE_KEY (loaded from .env.local when present),
 *      ALLOWED_EMAIL (owner e-mail, used only to obtain an owner read session).
 * Optional: ISOLATION_TEST_EMAIL (default mimoney-teste+1@gmail.com),
 *           ISOLATION_KEEP=1 (keep the throwaway user for inspection).
 *
 * Exit code 0 only when every check passes.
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

const URL = env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = env.SUPABASE_SERVICE_ROLE_KEY;
const OWNER_EMAIL = env.ALLOWED_EMAIL;
const TEST_EMAIL = env.ISOLATION_TEST_EMAIL || "mimoney-teste+1@gmail.com";
const KEEP = env.ISOLATION_KEEP === "1";

if (!URL || !ANON || !SERVICE || !OWNER_EMAIL) {
  console.error(
    "missing env: NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY / ALLOWED_EMAIL",
  );
  process.exit(2);
}

const admin = createClient(URL, SERVICE, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const anon = createClient(URL, ANON, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const OWNER_TABLES = [
  "accounts",
  "categories",
  "transactions",
  "bills",
  "transfers",
  "payroll_settings",
  "payroll_runs",
  "import_batches",
  "mcp_tokens",
  "audit_log",
  "mcp_idempotency",
];

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  [${detail}]` : ""}`);
}

async function findUserByEmail(email) {
  for (let page = 1; page < 50; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(`listUsers: ${error.message}`);
    const found = data.users.find(
      (u) => (u.email ?? "").toLowerCase() === email.toLowerCase(),
    );
    if (found) return found;
    if (data.users.length < 1000) return null;
  }
  return null;
}

async function ensureUser(email) {
  const existing = await findUserByEmail(email);
  if (existing) return { user: existing, created: false };
  const { data, error } = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
  });
  if (error || !data.user) throw new Error(`createUser(${email}): ${error?.message}`);
  return { user: data.user, created: true };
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
  return { token: otp.data.session.access_token, userId: otp.data.user.id };
}

async function rest(jwt, path, opts = {}) {
  const res = await fetch(`${URL}/rest/v1/${path}`, {
    method: opts.method ?? "GET",
    headers: {
      apikey: ANON,
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
      Prefer: opts.prefer ?? "return=representation",
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body, range: res.headers.get("content-range") };
}

async function countRows(jwt, table) {
  const r = await rest(jwt, `${table}?select=*&limit=1`, { prefer: "count=exact" });
  if (r.status !== 200 && r.status !== 206) return { status: r.status, count: null };
  const total = Number((r.range ?? "").split("/")[1] ?? NaN);
  return { status: 200, count: Number.isFinite(total) ? total : null };
}

async function counts(jwt) {
  const out = {};
  for (const table of OWNER_TABLES) out[table] = await countRows(jwt, table);
  return out;
}

function allZero(c) {
  return Object.values(c).every((v) => v.status === 200 && v.count === 0);
}

function fmtCounts(c) {
  return Object.entries(c)
    .map(([t, v]) => `${t}=${v.status === 200 ? v.count : `HTTP ${v.status}`}`)
    .join(" ");
}

const suffix = Date.now().toString(36);
const created = { accounts: [], categories: [], transactions: [] };
let testUser = null;

try {
  // ---------------------------------------------------------------- sessions
  const ensured = await ensureUser(TEST_EMAIL);
  testUser = ensured.user.id;
  console.log(
    `test user: ${TEST_EMAIL} (${ensured.created ? "created" : "reused"}, ${testUser.slice(0, 8)}…)`,
  );
  const owner = await sessionFor(OWNER_EMAIL);
  const test = await sessionFor(TEST_EMAIL);
  check("second e-mail has an authenticated session", Boolean(test.token), TEST_EMAIL);
  check("owner session still works (login untouched)", Boolean(owner.token), OWNER_EMAIL);
  check(
    "sessions are distinct users",
    owner.userId !== test.userId,
    `${owner.userId.slice(0, 8)}… ≠ ${test.userId.slice(0, 8)}…`,
  );

  // -------------------------------------------------------- owner baseline
  const ownerBefore = await counts(owner.token);
  console.log(`owner counts: ${fmtCounts(ownerBefore)}`);
  const ownerHasData = Object.values(ownerBefore).some((v) => v.count > 0);
  check("owner has real data to protect", ownerHasData, fmtCounts(ownerBefore));

  const ownerTx = await rest(owner.token, "transactions?select=id,account_id&limit=1");
  const ownerAcct = await rest(owner.token, "accounts?select=id&limit=1");
  const ownerTxId = Array.isArray(ownerTx.body) ? ownerTx.body[0]?.id : null;
  const ownerAcctId = Array.isArray(ownerAcct.body) ? ownerAcct.body[0]?.id : null;
  check("owner transaction id read for cross-tenant probe", Boolean(ownerTxId));
  check("owner account id read for cross-tenant probe", Boolean(ownerAcctId));

  // ----------------------------------------------- 1. second user starts empty
  const testBefore = await counts(test.token);
  console.log(`second user counts: ${fmtCounts(testBefore)}`);
  check(
    "second user starts with ZERO rows on every table",
    allZero(testBefore),
    fmtCounts(testBefore),
  );

  // ------------------------------------------- 2. cross-tenant reads by id
  const peekTx = await rest(
    test.token,
    `transactions?select=id,description,amount_cents&id=eq.${ownerTxId}`,
  );
  check(
    "second user cannot read owner transaction by id",
    peekTx.status === 200 && Array.isArray(peekTx.body) && peekTx.body.length === 0,
    `HTTP ${peekTx.status} rows=${Array.isArray(peekTx.body) ? peekTx.body.length : "?"}`,
  );
  const peekAcct = await rest(test.token, `accounts?select=id,name&id=eq.${ownerAcctId}`);
  check(
    "second user cannot read owner account by id",
    peekAcct.status === 200 && Array.isArray(peekAcct.body) && peekAcct.body.length === 0,
    `HTTP ${peekAcct.status} rows=${Array.isArray(peekAcct.body) ? peekAcct.body.length : "?"}`,
  );
  const peekAll = await rest(test.token, "transactions?select=id&limit=5");
  check(
    "second user sees no transactions at all",
    peekAll.status === 200 && Array.isArray(peekAll.body) && peekAll.body.length === 0,
    `HTTP ${peekAll.status} rows=${Array.isArray(peekAll.body) ? peekAll.body.length : "?"}`,
  );

  // ------------------------------------- 3. spoofed owner_id insert rejected
  const spoof = await rest(test.token, "accounts", {
    method: "POST",
    body: { owner_id: owner.userId, name: `spoof-${suffix}`, kind: "cash" },
  });
  check(
    "second user cannot insert with the owner's owner_id",
    spoof.status >= 400,
    `HTTP ${spoof.status} ${typeof spoof.body === "object" ? (spoof.body?.code ?? "") : ""}`.trim(),
  );

  // --------------------------------------------- 4. second user writes own data
  const insAcct = await rest(test.token, "accounts", {
    method: "POST",
    body: { name: `Conta Teste ${suffix}`, kind: "cash" },
  });
  const testAcct = Array.isArray(insAcct.body) ? insAcct.body[0] : null;
  if (testAcct?.id) created.accounts.push(testAcct.id);
  check(
    "second user can create its own account",
    insAcct.status === 201 && Boolean(testAcct?.id) && testAcct?.owner_id === test.userId,
    `HTTP ${insAcct.status} owner=${testAcct?.owner_id === test.userId ? "self" : (testAcct?.owner_id ?? "?")}`,
  );

  const insCat = await rest(test.token, "categories", {
    method: "POST",
    body: { name: `Categoria Teste ${suffix}`, direction: "out" },
  });
  const testCat = Array.isArray(insCat.body) ? insCat.body[0] : null;
  if (testCat?.id) created.categories.push(testCat.id);
  check(
    "second user can create its own category",
    insCat.status === 201 && Boolean(testCat?.id) && testCat?.owner_id === test.userId,
    `HTTP ${insCat.status}`,
  );

  let testTx = null;
  if (testAcct?.id) {
    const insTx = await rest(test.token, "transactions", {
      method: "POST",
      body: {
        occurred_on: "2026-12-20",
        account_id: testAcct.id,
        direction: "out",
        amount_cents: 1234,
        description: `Isolation probe ${suffix}`,
        source: "manual",
      },
    });
    testTx = Array.isArray(insTx.body) ? insTx.body[0] : null;
    if (testTx?.id) created.transactions.push(testTx.id);
    check(
      "second user can create its own transaction",
      insTx.status === 201 && Boolean(testTx?.id) && testTx?.owner_id === test.userId,
      `HTTP ${insTx.status}`,
    );
  }

  // -------------------------------------- 5. own data visible only to itself
  const ownCounts = await counts(test.token);
  check(
    "second user sees only its own rows (1 account / 1 category / 1 transaction)",
    ownCounts.accounts.count === 1 &&
      ownCounts.categories.count === 1 &&
      ownCounts.transactions.count === 1,
    fmtCounts(ownCounts),
  );

  if (testTx?.id) {
    const ownerPeekTx = await rest(
      owner.token,
      `transactions?select=id&id=eq.${testTx.id}`,
    );
    check(
      "owner cannot see the second user's transaction",
      ownerPeekTx.status === 200 &&
        Array.isArray(ownerPeekTx.body) &&
        ownerPeekTx.body.length === 0,
      `HTTP ${ownerPeekTx.status} rows=${Array.isArray(ownerPeekTx.body) ? ownerPeekTx.body.length : "?"}`,
    );
  }
  if (testAcct?.id) {
    const ownerPeekAcct = await rest(
      owner.token,
      `accounts?select=id&id=eq.${testAcct.id}`,
    );
    check(
      "owner cannot see the second user's account",
      ownerPeekAcct.status === 200 &&
        Array.isArray(ownerPeekAcct.body) &&
        ownerPeekAcct.body.length === 0,
      `HTTP ${ownerPeekAcct.status} rows=${Array.isArray(ownerPeekAcct.body) ? ownerPeekAcct.body.length : "?"}`,
    );
  }
  const ownerAfter = await counts(owner.token);
  const ownerCountsUnchanged = OWNER_TABLES.every(
    (t) => ownerAfter[t].count === ownerBefore[t].count,
  );
  check(
    "owner row counts unchanged by the second user's writes",
    ownerCountsUnchanged,
    `before=${fmtCounts(ownerBefore)} after=${fmtCounts(ownerAfter)}`,
  );

  // ------------------------------- 6. cross-tenant update/delete by id = 0 rows
  const patchOwner = await rest(
    test.token,
    `transactions?id=eq.${ownerTxId}&owner_id=eq.${owner.userId}`,
    { method: "PATCH", body: { description: "hacked" } },
  );
  check(
    "second user cannot update an owner transaction",
    patchOwner.status === 200 &&
      Array.isArray(patchOwner.body) &&
      patchOwner.body.length === 0,
    `HTTP ${patchOwner.status} rows=${Array.isArray(patchOwner.body) ? patchOwner.body.length : "?"}`,
  );
  const delOwner = await rest(
    test.token,
    `transactions?id=eq.${ownerTxId}&owner_id=eq.${owner.userId}`,
    { method: "DELETE" },
  );
  check(
    "second user cannot delete an owner transaction",
    delOwner.status === 200 && Array.isArray(delOwner.body) && delOwner.body.length === 0,
    `HTTP ${delOwner.status} rows=${Array.isArray(delOwner.body) ? delOwner.body.length : "?"}`,
  );

  // -------------------- 7. cross-tenant FK reference (own tx -> owner account)
  const crossRef = await rest(test.token, "transactions", {
    method: "POST",
    body: {
      occurred_on: "2026-12-20",
      account_id: ownerAcctId,
      direction: "out",
      amount_cents: 999,
      description: `cross-ref ${suffix}`,
      source: "manual",
    },
  });
  check(
    "second user cannot attach its transaction to the owner's account",
    crossRef.status >= 400,
    `HTTP ${crossRef.status} ${typeof crossRef.body === "object" ? (crossRef.body?.code ?? "") : ""}`.trim(),
  );

  // ----------------------------------------------- 8. spoofed owner_id update
  if (testTx?.id) {
    const steal = await rest(test.token, `transactions?id=eq.${testTx.id}`, {
      method: "PATCH",
      body: { owner_id: owner.userId },
    });
    check(
      "second user cannot reassign its row to the owner",
      steal.status >= 400,
      `HTTP ${steal.status} ${typeof steal.body === "object" ? (steal.body?.code ?? "") : ""}`.trim(),
    );
  }
} catch (error) {
  check(
    "probe completed without unexpected error",
    false,
    String(error?.message ?? error),
  );
} finally {
  // ---------------------------------------------------------------- cleanup
  if (testUser && !KEEP) {
    const del = await admin.auth.admin.deleteUser(testUser);
    if (del.error) {
      console.error(`cleanup: deleteUser failed: ${del.error.message}`);
      results.push({
        name: "cleanup delete throwaway user",
        pass: false,
        detail: del.error.message,
      });
    } else {
      console.log(
        `cleanup: deleted throwaway user ${TEST_EMAIL} (cascade removed its rows)`,
      );
    }
  } else if (KEEP) {
    console.log(`cleanup skipped (ISOLATION_KEEP=1); user ${TEST_EMAIL} kept`);
  }
}

const failed = results.filter((r) => !r.pass);
console.log(
  `\nSUMMARY: ${results.length - failed.length}/${results.length} checks passed` +
    (failed.length ? ` — FAILED: ${failed.map((f) => f.name).join(" | ")}` : ""),
);
process.exit(failed.length === 0 ? 0 : 1);
