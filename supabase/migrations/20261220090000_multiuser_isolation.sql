-- TASK-9.1 — multiuser isolation hardening.
--
-- MiMoney becomes multi-user: every authenticated e-mail owns its own rows and
-- RLS (`owner_id = auth.uid()`) is the single boundary. This migration removes
-- the single-user allowlist from the DB, makes uniqueness per-owner (bills PK,
-- transactions.external_hash) so two users never collide on the same bill id or
-- CSV hash, blocks cross-tenant FK references, and trims excess privileges from
-- `authenticated`.
--
-- What changes:
--   1. `public.is_owner()` no longer consults `allowed_emails`: it is true for
--      ANY authenticated user (`auth.uid() is not null`). The name is kept so
--      every existing `<table>_owner_all` policy keeps its shape
--      (`owner_id = auth.uid() and public.is_owner()`); anon stays false.
--      `allowed_emails` remains as a legacy/owner registry, no longer gating
--      login or RLS.
--   2. `bills` primary key: `(id)` -> `(owner_id, id)`. Two users can both have
--      a bill id such as `salario-31` or `aluguel` without colliding.
--   3. `transactions.external_hash`: global UNIQUE -> UNIQUE `(owner_id,
--      external_hash) WHERE external_hash IS NOT NULL`. Two users importing the
--      same CSV no longer collide (nor dedupe each other's rows).
--   4. Same-owner reference triggers: transactions.account_id/category_id/
--      refund_of_id/transfer_id, bills.paid_transaction_id and transfers
--      accounts must belong to the row's owner. RLS protects reads; these
--      triggers stop a user from pointing their own rows at another user's
--      ids (which would be a cross-tenant FK oracle / data corruption).
--   5. Least privilege: `authenticated` had TRUNCATE/REFERENCES/TRIGGER on all
--      public tables (from Supabase default privileges). TRUNCATE bypasses RLS,
--      so revoke them for existing and future tables.
--
-- Idempotent: safe to re-run.

-- ---------------------------------------------------------------- 1. is_owner()

create or replace function public.is_owner()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- Multiuser: any authenticated user is an owner of their own rows.
  -- Kept name for policy compatibility; the allowlist no longer gates data.
  select auth.uid() is not null;
$$;

comment on function public.is_owner() is
  'True for any authenticated user (auth.uid() is not null). RLS uses owner_id = auth.uid() as the tenant boundary; allowed_emails is legacy.';

revoke all on function public.is_owner() from public;
revoke all on function public.is_owner() from anon;
grant execute on function public.is_owner() to authenticated, service_role;

-- ---------------------------------------------------------------- 2. bills PK

do $$
begin
  if exists (
    select 1
    from pg_constraint
    where conrelid = 'public.bills'::regclass
      and conname = 'bills_pkey'
      and pg_get_constraintdef(oid) = 'PRIMARY KEY (id)'
  ) then
    alter table public.bills drop constraint bills_pkey;
    alter table public.bills add constraint bills_pkey primary key (owner_id, id);
  end if;
end;
$$;

-- ------------------------------------------------- 3. external_hash per owner

alter table public.transactions drop constraint if exists transactions_external_hash_key;
create unique index if not exists transactions_owner_external_hash_uidx
  on public.transactions (owner_id, external_hash)
  where external_hash is not null;

-- ------------------------------------------- 4. same-owner reference guards

create or replace function public.transactions_enforce_owner_refs()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if new.account_id is not null and not exists (
    select 1 from public.accounts a
    where a.id = new.account_id and a.owner_id = new.owner_id
  ) then
    raise exception 'account % does not belong to the transaction owner', new.account_id
      using errcode = 'foreign_key_violation';
  end if;

  if new.category_id is not null and not exists (
    select 1 from public.categories c
    where c.id = new.category_id and c.owner_id = new.owner_id
  ) then
    raise exception 'category % does not belong to the transaction owner', new.category_id
      using errcode = 'foreign_key_violation';
  end if;

  if new.refund_of_id is not null and not exists (
    select 1 from public.transactions t
    where t.id = new.refund_of_id and t.owner_id = new.owner_id
  ) then
    raise exception 'refund_of % does not belong to the transaction owner', new.refund_of_id
      using errcode = 'foreign_key_violation';
  end if;

  if new.transfer_id is not null and not exists (
    select 1 from public.transfers tr
    where tr.id = new.transfer_id and tr.owner_id = new.owner_id
  ) then
    raise exception 'transfer % does not belong to the transaction owner', new.transfer_id
      using errcode = 'foreign_key_violation';
  end if;

  return new;
end;
$$;

drop trigger if exists transactions_enforce_owner_refs on public.transactions;
create trigger transactions_enforce_owner_refs
  before insert or update on public.transactions
  for each row execute function public.transactions_enforce_owner_refs();

create or replace function public.bills_enforce_owner_refs()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if new.paid_transaction_id is not null and not exists (
    select 1 from public.transactions t
    where t.id = new.paid_transaction_id and t.owner_id = new.owner_id
  ) then
    raise exception 'paid_transaction % does not belong to the bill owner', new.paid_transaction_id
      using errcode = 'foreign_key_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists bills_enforce_owner_refs on public.bills;
create trigger bills_enforce_owner_refs
  before insert or update on public.bills
  for each row execute function public.bills_enforce_owner_refs();

create or replace function public.transfers_enforce_owner_refs()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if not exists (
    select 1 from public.accounts a
    where a.id = new.from_account_id and a.owner_id = new.owner_id
  ) then
    raise exception 'from_account % does not belong to the transfer owner', new.from_account_id
      using errcode = 'foreign_key_violation';
  end if;

  if not exists (
    select 1 from public.accounts a
    where a.id = new.to_account_id and a.owner_id = new.owner_id
  ) then
    raise exception 'to_account % does not belong to the transfer owner', new.to_account_id
      using errcode = 'foreign_key_violation';
  end if;

  return new;
end;
$$;

drop trigger if exists transfers_enforce_owner_refs on public.transfers;
create trigger transfers_enforce_owner_refs
  before insert or update on public.transfers
  for each row execute function public.transfers_enforce_owner_refs();

-- ---------------------------------------------------------------- 5. grants

-- TRUNCATE bypasses RLS; authenticated must never hold it (nor REFERENCES /
-- TRIGGER). Supabase default privileges grant arwdDxtm to authenticated on new
-- tables in public, so revoke on existing tables and change the default.
revoke truncate, references, trigger on all tables in schema public from authenticated;
revoke truncate, references, trigger on all tables in schema public from anon;
alter default privileges for role postgres in schema public
  revoke truncate, references, trigger on tables from authenticated;
alter default privileges for role postgres in schema public
  revoke truncate, references, trigger on tables from anon;
