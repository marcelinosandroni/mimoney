# 🐘 SUPABASE (Postgres + Auth + RLS)

> Spine: [clean-code.md](./clean-code.md). Related: [next.md](./next.md),
> [database.md](./database.md), [typescript.md](./typescript.md).

> This app uses **Supabase** instead of Prisma: SQL migrations versioned in
> `supabase/migrations/`, `@supabase/ssr` for session in Next, `service_role`
> strictly server-side.

## 🚨 Non-negotiable rules

1. **Migrations are SQL files in `supabase/migrations/`** (`<timestamp>_<name>.sql`,
   committed). `supabase db reset` locally, `supabase db push` / `migrate deploy` in
   production. Editing the schema in the dashboard is FORBIDDEN — it leaves no trace.
2. **RLS enabled on EVERY table** (`alter table … enable row level security`).
   Deny by default; owner policy `auth.uid() = owner_id`; no policy for `anon`.
3. **`service_role` only in `server-only` modules** (`src/lib/server/`). Never in
   client components, never prefixed `NEXT_PUBLIC_`. The anon key must read 0 rows.
4. **Auth runs before validation** in every Server Action and Route Handler. Magic
   link with single-user **email allowlist**; session refresh in `proxy.ts`.
5. **Money is `bigint` cents.** Never `float`/`numeric` for money; dates in
   `America/Sao_Paulo`.
6. **Explicit `select` and owner filter on every query**; the surface layer calls
   `features/*/queries.ts` — never a bare Supabase client in a component.
7. **Multi-table writes are atomic**: Postgres function (RPC) or a single
   transaction. Transfers write both legs in one statement/RPC.
8. **Types are generated**: `supabase gen types typescript --local >
   src/lib/server/supabase/database.types.ts`. No `any`.
9. **Tests**: integration against local Supabase (never prod); a test asserts every
   `pg_class.relrowsecurity = true` and anon reads 0 rows.

## 🧱 Where things live

```text
supabase/
├── migrations/*.sql             # the schema is the source of truth
└── config.toml
src/lib/server/supabase/
├── client.ts                    # browser client (public env only)
├── server.ts                    # server client via @supabase/ssr (cookies async)
├── admin.ts                     # service_role — server-only
└── database.types.ts            # generated types
```

## 🧩 Example

```ts
// src/lib/server/supabase/server.ts
import "server-only";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";

export async function createClient() {
  const store = await cookies(); // Next 16: cookies() is async
  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: { getAll: () => store.getAll(), setAll: (c) => c.forEach(({ name, value, options }) => store.set(name, value, options)) },
  });
}
```

## 🚫 Forbidden

| Pattern | Why | Do instead |
| --- | --- | --- |
| Table without RLS | anon leaks rows | `enable row level security` + owner policy |
| `service_role` imported in a component/action | full DB access to the browser | server-only module, `src/lib/server/` |
| Schema changed via dashboard | no diff, no review, drift | commit a migration |
| `select("*")` on the ledger | payload + leaks columns | explicit column list |
| `numeric`/float money | rounding drift | `bigint` cents + format in UI |
| Client key in `NEXT_PUBLIC_*` for admin | secret shipped | anon key with RLS only |
