# MiMoney MCP

Reference for the MiMoney MCP surface: Streamable HTTP (production) and stdio
(local) share one registry, one scope model and one write contract.

| Transport | Endpoint | Auth |
| --- | --- | --- |
| Streamable HTTP (stateless) | `POST https://mimoney.marcelinosandroni.com/api/mcp` | `Authorization: Bearer mm_…` |
| stdio (local) | `pnpm mcp` (`MIMONEY_MCP_TOKEN` / `FINANCEIRO_MCP_TOKEN`) | same token table |

The HTTP endpoint is **stateless**: `POST` only (`GET`/`DELETE` → 405, no
`Mcp-Session-Id`), `Accept: application/json, text/event-stream`, body capped
at 4 MB.

## Auth and scopes

- `Authorization: Bearer <token>` is mandatory. Missing, malformed, unknown or
  revoked tokens → **401** `{"error":"unauthorized"}` before any tool runs.
- Tokens look like `mm_…` (32 random bytes, base64url, created with
  `pnpm mcp:token create --name <name> --scope <scope>`). Only the SHA-256
  hash (`mcp_tokens.token_hash`) is stored; the clear token is printed once and
  never logged or returned by the API.
- `last_used_at` is updated on every authenticated call.
- Scopes:

| Scope | Allowed tools |
| --- | --- |
| `read` | the 11 read tools |
| `write` | the 11 read tools + the 14 write tools |
| `admin` | same tool access as `write` (reserved for CLI/UI token routing + audit) |

`tools/list` only advertises tools the token's scope allows. Calling a write
tool with a `read` token → **403** JSON-RPC error `-32003`.

## Rate limit

Each token has an independent sliding window of **120 requests / 60 seconds**
on `/api/mcp` (all methods, including `tools/list` and `tools/call`; `dry_run`
counts). Checked right after auth, so unknown/revoked tokens never consume a
bucket.

When the budget is spent, the next request returns:

```http
HTTP/1.1 429 Too Many Requests
Content-Type: application/json
Retry-After: <seconds>

{
  "jsonrpc": "2.0",
  "id": null,
  "error": {
    "code": -32002,
    "message": "Rate limit exceeded: max 120 requests per 60s per token."
  }
}
```

The window expires on its own (sliding window, in-memory per server process);
after 60 s the same token works again. Other tokens are unaffected. The limiter
is per instance best-effort (same store used for token mutations in
`src/lib/server/rate-limit.ts`), which is enough to stop runaway scripts and
accidental retry loops.

## Tools (25 = 11 read + 14 write)

### Read — scope `read`

| Tool | Parameters | Returns |
| --- | --- | --- |
| `get_balance` | `date?` (ISO `YYYY-MM-DD`, default today `America/Sao_Paulo`) | `availableCents`/`availableBrl` (cash + banks + daily liquidity), `cards[]` (never in available), `outside[]`, per-account breakdown. |
| `list_accounts` | `date?` (ISO `YYYY-MM-DD`, default today `America/Sao_Paulo`) | Active accounts with the balance as of `date`, computed by the same `balance.ts` rule as `get_balance`: `id`, `name`, `kind`, `usable`, `outsideBalance`, `cardMask`, `openingCents`, `transactionsCents`, `balanceCents`, `balanceBrl` and `bucket` (`available`\|`cards`\|`outside`); plus `availableCents`/`availableBrl` and `count`. |
| `list_transactions` | `from`, `to` (required, inclusive), `account?` (id or name), `category?` (id or name), `direction?` (`in`\|`out`), `q?` (text search), `bill_id?` (bill whose `paid_transaction_id` matches), `include_transfers?` (default `true`; `false` drops transfer legs), `order?` (`date_desc` default \| `date_asc`), `limit?` (1..500, default 100) | Ledger rows ordered by date (`order`) then id (`count`, `totalCount`, `hasMore`, `order`), with `isRefund`, `refundOfId`, `transferId`. |
| `export_transactions` | same filters as `list_transactions` (`from`, `to`, `account?`, `category?`, `direction?`, `q?`, `bill_id?`, `include_transfers?`, `order?`) — **no limit / never truncated** | pt-BR CSV (`;` delimiter, UTF-8, LF): content text is the CSV; `structuredContent` carries `{ from, to, count, order, filename, mimeType, delimiter, columns, csv }`. Columns: `Data; Direção; Conta; Categoria; Descrição; Detalhe; Valor (BRL); Valor (centavos); Estorno; Transferência; Origem; ID`. Signed values: `out` negative, `in` positive (BRL `-120,00` and cents `-12000`); fields with `;`, `"` or newline are RFC-4180 quoted. |
| `get_realized` | `from`, `to` (required, inclusive) | Period totals `entriesCents`, `exitsCents`, `netCents`, `consideredCount`, `grossCount`, `excluded`, `refunds`, `byCategory`, `byDay`. Excludes refunds, paired/voided purchases and transfers. |
| `get_forecast` | `as_of?` (default today), `to?` (default 31/12 of `as_of`) | Day-by-day projected balance (`disponivelHojeCents`, `dinheiroFinalCents`, `cartoes`, `totalCents`), open bills in the window, salary estimate and scenarios. |
| `list_bills` | `status?` (`aberto`\|`pago`\|`recebido`\|`condicional`\|`retido`\|`zerado`\|`a_renegociar`), `due_before?` (ISO date, inclusive; bills without a due date excluded) | Bills ordered by due date, priority, id; amounts in cents (`amountMinCents`/`amountMaxCents`). |
| `get_budget` | `id?` **or** `month` (`YYYY-MM`) + `category_id?` (id; null/omitted = general budget) | One row from `budgets` (`id`, `categoryId`, `categoryName`, `month`, `amountCents`/`amountBrl`, `note`), always scoped to the token owner. |
| `list_budgets` | `month?` (`YYYY-MM`), `category_id?` (id; `null` = general only; omitted = all) | Owner's budgets newest month first (`count`, `budgets[]`), each with category name and amounts in cents. |
| `list_transfers` | `from`, `to` (required, inclusive), `account?` (id or name — origem ou destino), `limit?` (1..500, default 100) | Owner's transfers in the period, newest first (`count`, `totalCount`, `hasMore`), each with `fromAccount`/`toAccount` names, `amountCents`/`amountBrl`, `kind` (`cdb_apply`\|`cdb_redeem`\|`internal`), `note` and **both legs** (`legs[]` with `id`, `direction` `out`/`in`, `accountId`, `account`, `amountCents`, `occurredOn`, `description`). |
| `list_import_batches` | `kind?` (`caixa`\|`alelo`), `limit?` (1..200, default 50) | Owner's `import_batches` newest first (`count`, `totalCount`, `hasMore`), each with `filename`, `fileSha256`, `lines`, `imported`, `duplicates`, `errors[]`, `errorsCount` and reconciliation status: `reconciliationStatus` (`ok`\|`error`), `reconciliationErrors[]` (errors prefixed `conciliação`), `importErrors[]`, `createdAt`. |

### Write — scope `write`

Every write tool requires `idempotency_key` (string, 8..128 chars after trim)
and accepts `dry_run` (boolean). Unknown keys are rejected (strict schemas).

| Tool | Parameters | Behavior |
| --- | --- | --- |
| `create_transaction` | `occurred_on`, `account_id`, `direction`, `amount_cents` (>0 int), `description`, `category_id?`, `detail?`, `source?` (`manual` default), `external_hash?`, `is_refund?`, `refund_of_id?` | Inserts one ledger row; category must exist and match direction; refunds are always `in` and point to an `out` purchase. Returns `{ transaction }`. |
| `update_transaction` | `id` + any of `occurred_on`, `account_id`, `direction`, `amount_cents`, `category_id`, `description`, `detail`, `is_refund`, `refund_of_id` | Partial update re-validated by the domain; a transfer leg cannot be edited alone. |
| `delete_transaction` | `id` | Hard delete; deleting a transfer leg removes the whole pair; refuses rows referenced by `bills.paid_transaction_id` or by refunds. Returns `{ deleted: true, id }`. |
| `upsert_bill` | `id?` (omit to create), `kind` (`pagar`\|`receber`), `description`, `amount_min_cents`, `amount_max_cents`, `precision` (`exact`\|`estimate`\|`range`), `due_on?`, `status`, `recurrence` (`monthly`\|`none`), `source?`, `note?`, `priority` (1..3) | Creates or updates a bill; `exact` requires min == max; preserves `paid_transaction_id` on update. |
| `mark_bill_paid` | `bill_id`, `paid_on`, `account_id?` (default: single active cash account), `amount_cents?` (required for estimate/range), `category_id?` | Creates ONE transaction with deterministic `external_hash = bill:<id>:<YYYY-MM>`, links `paid_transaction_id`, refuses an already-paid bill; monthly recurrence spawns the next occurrence. |
| `link_refund` | `refund_id` (`is_refund=true`, `in`), `purchase_id` (`out`, not a refund/transfer) | Pairs refund ↔ purchase (refund ≤ purchase, no cycles); `get_realized` starts netting the pair. |
| `delete_bill` | `bill_id` | Deletes an unpaid bill (owner-scoped); it disappears from `list_bills`. **Refuses a paid bill** with a clear error when `paid_transaction_id` is set or a ledger row carries `external_hash = bill:<id>:<YYYY-MM>` — undo the payment first. `dry_run` previews `{ dryRun: true, action: "delete", bill }`; returns `{ deleted: true, id, bill }`. |
| `create_transfer` | `from_account_id`, `to_account_id` (distinct, active), `amount_cents` (>0 int), `occurred_on`, `description?`, `kind?` (`cdb_apply`\|`cdb_redeem`\|`internal`) | Atomic two-leg pair (`out` + `in`, same amount/date/`transfer_id`) via the `create_transfer` RPC — never a single leg. Returns `{ transfer, legs }`. |
| `delete_transfer` | `transfer_id` | Removes the transfer header **and both legs atomically** via the `delete_transfer` RPC (owner checked before the RPC); the accounts' balance returns to the previous state. Never leaves a single leg. `dry_run` previews `{ dryRun: true, action: "delete", transfer, legsRemoved }`; returns `{ deleted: true, id, legsRemoved, transfer }`. |
| `import_extrato` | `kind` (`caixa`\|`alelo`), `csv_base64` **or** `csv` (plain text), `filename?` | Parses, dedupes by `external_hash` against the ledger, inserts only new rows, records an `import_batches` entry and reconciles. Returns a compact report (`lines`, `imported`, `duplicates`, `errors`, `reconciled`) — never the CSV. |
| `compute_payroll` | `gross_cents`, `vale_cents?`, `dependents?` (0..20), `health_cents?`, `dental_cents?`, `other_deductions_cents?`, `irrf_mode?` (`dependent` default \| `simplified` \| `auto`) | Pure INSS/IRRF 2026 calculation; persists nothing (`dry_run` irrelevant). |
| `upsert_budget` | `id?`, `category_id?` (null/omitted = general), `month` (`YYYY-MM`), `amount_cents` (>0 int), `note?` | Creates or updates the single row for `(owner, category, month)` respecting the unique index (null category is its own key); without `id` updates in place, with `id` updates that row and refuses moving onto another occupied `(category, month)`. Category must belong to the owner. `dry_run` returns `{ dryRun: true, action, budget }` and writes nothing. |
| `upsert_account` | `id?` (omit to create), `name` (unique per owner, ≤60 chars), `kind` (`cash`\|`bank`\|`liquidity`), `usable?` (default true), `outside_balance?` (default false), `opening_cents?` (int ≥ 0, default 0) | Creates or updates an account; only the MCP-managed columns are written (`institution`/`card_mask`/`note` untouched on update). Duplicate name of the same owner is refused; an `id` of another owner is "not found". Cards are UI-only (not creatable here). Returns `{ created, updated, account }`. |
| `delete_account` | `account_id` | Hard-deletes an account with **nothing linked**. Refuses with a domain error (nothing deleted, counts in the message) when the account still has ledger rows or transfer legs; `dry_run: true` still runs the link check. Returns `{ deleted: true, accountId, name }`. |

## Write envelope (idempotency, dry_run, 409)

All 14 write tools wrap their domain args with:

```json
{
  "idempotency_key": "pedido-2026-12-24-0001",
  "dry_run": false
}
```

Rules (enforced in `src/lib/mcp/write.ts` + `idempotency.ts`):

1. **`idempotency_key` is mandatory**, 8..128 characters after trim. Missing or
   out of range → `isError: true` with the envelope message (HTTP-level
   preflight reports JSON-RPC `-32602`).
2. **Same key + same payload** (canonical hash of parsed domain args, envelope
   stripped) → the stored `CallToolResult` is replayed; nothing is written
   twice.
3. **Same key + different payload**, or a key still `pending` (in flight) →
   **409 Conflict** (JSON-RPC error `-32009` in the HTTP preflight, or
   `isError` with a `409 Conflict:` message from the tool wrapper).
4. **Failed attempts release the claim**, so a corrected retry with the same
   key can run.
5. **`dry_run: true`** validates and returns a preview (`dryRun: true`) without
   persisting and without touching the idempotency store; the call still gets an
   `audit_log` row.
6. The uniqueness key in `mcp_idempotency` is
   `(owner_id, tool, idempotency_key)` — the same `idempotency_key` under two
   different owners is two independent keys.

## Multi-tenant isolation

MCP runs on the `service_role` Supabase client (bypasses RLS), so isolation is
enforced in code, not by the database:

- Every request resolves the Bearer token to exactly one `owner_id`
  (`mcp_tokens.token_hash` lookup) and builds a per-request MCP server bound to
  `{ tokenId, ownerId, scope }`.
- Every read/write source query filters by `.eq("owner_id", ownerId)`
  (`read-source.ts`, `write-*-source.ts`); writes stamp `owner_id` from the
  token, never from the request body.
- `mcp_idempotency`, `audit_log`, `import_batches` and every ledger table are
  scoped by `owner_id`; cross-owner ids in args are simply "not found".
- `bills` uses the composite primary key `(owner_id, id)` (migration
  `20261220090000_multiuser_isolation.sql`), so two owners may hold the same
  bill id without collision.
- Automated proof: `tests/unit/mcp-isolation.test.ts` drives the real
  `handleMcpRequest` + real sources against an in-memory fake `supabaseAdmin`
  with **no implicit owner filtering**, with two owners A/B: token B reads only
  B's data on every read tool (including `list_transfers`,
  `list_import_batches` and `export_transactions` CSV), cannot update/delete/mark-paid/transfer/refund/
  delete_bill/delete_transfer A's rows, cannot create/edit/delete A's accounts
  (cross-owner account id is "not found"), idempotency keys are per owner, B
  never sees A's audit rows. The
  MIMONEY-MCP-04 adds `tests/unit/mcp-crud-finance.test.ts` (same harness) for
  `delete_bill`, `list_transfers`, `delete_transfer` and `list_import_batches`.
  The live-service variant is `pnpm check:isolation` (`scripts/check-isolation.mjs`,
  creates and deletes a throwaway second user).

## curl examples

```bash
export MIMONEY_MCP_URL="https://mimoney.marcelinosandroni.com/api/mcp"
export MIMONEY_MCP_TOKEN="mm_…"   # from pnpm mcp:token create

# initialize (stateless: optional, no session header returned)
curl -s "$MIMONEY_MCP_URL" \
  -H "Authorization: Bearer $MIMONEY_MCP_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"0.1.0"}}}'

# list the tools visible to this token's scope
curl -s "$MIMONEY_MCP_URL" \
  -H "Authorization: Bearer $MIMONEY_MCP_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'

# read: balance at a date
curl -s "$MIMONEY_MCP_URL" \
  -H "Authorization: Bearer $MIMONEY_MCP_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_balance","arguments":{"date":"2026-12-24"}}}'

# write: dry-run first, then commit with the same idempotency_key
curl -s "$MIMONEY_MCP_URL" \
  -H "Authorization: Bearer $MIMONEY_MCP_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"create_transaction","arguments":{"occurred_on":"2026-12-24","account_id":"<account-id>","direction":"out","amount_cents":2590,"description":"Mercado","idempotency_key":"pedido-2026-12-24-0001","dry_run":true}}}'
```

Local dev: replace the URL with `http://localhost:3000/api/mcp`. Preview:
`https://mimoney.dev.marcelinosandroni.com/api/mcp`. stdio clients spawn
`pnpm mcp` with `MIMONEY_MCP_TOKEN` in the environment (see README "Hermes
(dev) registration").

## Error reference

| Where | Status / field | Code | Meaning |
| --- | --- | --- | --- |
| HTTP auth | `401` `{"error":"unauthorized"}` | — | Missing/malformed/unknown/revoked Bearer token |
| HTTP auth | `503` | — | Auth backend unavailable (Supabase env missing) |
| HTTP rate limit | `429` + `Retry-After` | `-32002` | Token spent its 120 req / 60 s budget |
| HTTP scope preflight | `403` | `-32003` | Token scope cannot call this tool |
| HTTP idempotency preflight | `409` | `-32009` | `idempotency_key` reused with different payload / in flight |
| HTTP envelope | `400` | `-32602` | Write call without a valid `idempotency_key` / envelope |
| HTTP other | `405` | — | Method other than `POST` |
| Tool result | `isError: true` | — | Domain/validation failure; safe to correct and retry (claim released) |

Every tool call — read or write, success or failure, dry-run included — writes
one row to `audit_log` (`owner_id`, `token_id`, `tool`, params, result summary,
`ok`, error, `duration_ms`, `dry_run`, `idempotency_key`); tokens and secrets
are never recorded.

## Verification

```bash
pnpm test                                         # full unit suite (includes tests/unit/mcp-isolation.test.ts)
pnpm exec vitest run tests/unit/mcp-isolation.test.ts
pnpm check:isolation                              # live Supabase, throwaway 2nd user (env required)
pnpm mcp:smoke                                    # stdio smoke with MIMONEY_MCP_TOKEN
```
