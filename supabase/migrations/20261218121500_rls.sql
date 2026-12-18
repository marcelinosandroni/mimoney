-- TASK-1.4 — Row Level Security for every table in `public`, owner policies,
-- single-user e-mail allowlist, owner_id default/immutability trigger and
-- least-privilege GRANTs.
--
-- Owner model (single-user):
--   * `public.allowed_emails` holds the owner e-mail(s); seeded from ALLOWED_EMAIL.
--     TASK-2.3 reuses the same allowlist at login (and `is_allowed_email()`).
--   * Every data table already carries `owner_id uuid not null default auth.uid()`.
--     A BEFORE INSERT/UPDATE trigger `enforce_owner_id()` fills a null owner_id
--     from auth.uid(), rejects an owner_id that disagrees with auth.uid() and
--     makes owner_id immutable on UPDATE.
--   * `public.is_owner()` = auth.uid() is set AND the JWT e-mail is in
--     allowed_emails. Tables without owner_id (none today; future ones such as
--     mcp_tokens/audit_log) use `public.is_owner()` directly.
--   * Policy `<table>_owner_all`: `owner_id = auth.uid() and public.is_owner()`
--     for role `authenticated` (USING + WITH CHECK). No policies for `anon`;
--     anon has zero table privileges, so every read fails or returns 0 rows.
--   * `service_role` bypasses RLS (BYPASSRLS) and keeps ALL grants; it is the
--     only role with write access to `allowed_emails`.
--   * `supabase db reset` applies this after core_schema/import_batches/payroll/
--     transfers — all of which created their tables with RLS intentionally off.

-- ---------------------------------------------------------------- allowlist

create table public.allowed_emails (
  email text primary key,
  label text,
  created_at timestamptz not null default now(),
  constraint allowed_emails_email_normalized
    check (email = lower(btrim(email)) and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')
);

alter table public.allowed_emails enable row level security;

-- Seed the single owner e-mail (allowlist of one).
insert into public.allowed_emails (email, label)
values ('marcelino.sandroni@gmail.com', 'owner')
on conflict (email) do nothing;

-- The matching authenticated user may read only its own allowlist row;
-- writes (insert/update/delete) are service_role-only (bypasses RLS).
create policy allowed_emails_select_self on public.allowed_emails
  for select to authenticated
  using (email = lower(btrim(coalesce(auth.jwt() ->> 'email', ''))));

-- ---------------------------------------------------------------- helper functions

create or replace function public.is_allowed_email(p_email text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.allowed_emails ae
    where ae.email = lower(btrim(coalesce(p_email, '')))
  );
$$;

create or replace function public.is_owner()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
     and public.is_allowed_email(auth.jwt() ->> 'email');
$$;

-- ---------------------------------------------------------------- owner_id trigger

-- * BEFORE INSERT: derive owner_id from auth.uid() when missing; require a
--   non-null owner; reject an owner_id that differs from auth.uid() (when the
--   caller is an end user).
-- * BEFORE UPDATE: owner_id is immutable.
create or replace function public.enforce_owner_id()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'UPDATE' then
    if new.owner_id is distinct from old.owner_id then
      raise exception 'owner_id is immutable (row %, % -> %)', old.id, old.owner_id, new.owner_id
        using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if new.owner_id is null then
    new.owner_id := auth.uid();
  end if;

  if new.owner_id is null then
    raise exception 'owner_id is required (auth.uid() is null; pass owner_id explicitly)'
      using errcode = 'not_null_violation';
  end if;

  if auth.uid() is not null and new.owner_id <> auth.uid() then
    raise exception 'owner_id must equal auth.uid()'
      using errcode = 'insufficient_privilege';
  end if;

  return new;
end;
$$;

-- ---------------------------------------------------------------- enable RLS + triggers + policies

do $$
declare
  t text;
  owner_tables constant text[] := array[
    'accounts', 'categories', 'transactions', 'bills',
    'import_batches', 'payroll_settings', 'payroll_runs', 'transfers'
  ];
begin
  foreach t in array owner_tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);

    execute format('drop trigger if exists %I on public.%I', t || '_enforce_owner_id', t);
    execute format(
      'create trigger %I before insert or update on public.%I '
      'for each row execute function public.enforce_owner_id()',
      t || '_enforce_owner_id', t
    );

    execute format('drop policy if exists %I on public.%I', t || '_owner_all', t);
    execute format(
      'create policy %I on public.%I for all to authenticated '
      'using (owner_id = auth.uid() and public.is_owner()) '
      'with check (owner_id = auth.uid() and public.is_owner())',
      t || '_owner_all', t
    );
  end loop;
end;
$$;

-- Future tables created by later migrations must not default to anon-visible.
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;

-- ---------------------------------------------------------------- grants

-- PUBLIC / anon: no privileges at all on data tables, sequences or functions.
revoke all on all tables in schema public from public;
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from public;
revoke all on all sequences in schema public from anon;
revoke all on all functions in schema public from public;
revoke all on all functions in schema public from anon;
revoke create on schema public from public;
revoke create on schema public from anon;
revoke create on schema public from authenticated;
grant usage on schema public to anon, authenticated, service_role;

-- authenticated: CRUD only through RLS (owner rows only). allowed_emails is
-- read-your-own-row (policy above); no write grants.
grant select, insert, update, delete on
  public.accounts,
  public.categories,
  public.transactions,
  public.bills,
  public.import_batches,
  public.payroll_settings,
  public.payroll_runs,
  public.transfers
to authenticated;

grant select on public.allowed_emails to authenticated;

-- service_role (server-side only): full access, bypasses RLS.
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;

-- Functions: authenticated executes the domain RPCs + helpers; anon never.
grant execute on function public.is_allowed_email(text) to authenticated, service_role;
grant execute on function public.is_owner() to authenticated, service_role;
grant execute on function public.create_transfer(uuid, uuid, bigint, public.transfer_kind, date, text, uuid)
  to authenticated, service_role;
grant execute on function public.delete_transfer(uuid) to authenticated, service_role;
grant execute on all functions in schema public to service_role;
