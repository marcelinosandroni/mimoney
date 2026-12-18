-- TASK-1.2 — core schema: accounts, categories, transactions, bills.
-- Money is stored in cents as BIGINT (never float/numeric); dates are stored in
-- America/Sao_Paulo semantics (plain `date` columns + DB session timezone set below).
-- RLS is intentionally NOT enabled here (TASK-1.4); `transfers` / `transactions.transfer_id`
-- are intentionally NOT created here (TASK-1.3).

-- Session timezone for this database so timestamptz renders/derives in America/Sao_Paulo.
do $$
begin
  execute format('alter database %I set timezone to %L', current_database(), 'America/Sao_Paulo');
end $$;

-- ---------------------------------------------------------------- enums

create type public.account_kind as enum ('cash', 'bank', 'liquidity', 'card');

create type public.direction as enum ('in', 'out');

create type public.transaction_source as enum ('manual', 'csv_import', 'payroll', 'system');

create type public.bill_kind as enum ('pagar', 'receber');

create type public.bill_precision as enum ('exact', 'estimate', 'range');

create type public.bill_status as enum (
  'aberto', 'pago', 'recebido', 'condicional', 'retido', 'zerado', 'a_renegociar'
);

create type public.bill_recurrence as enum ('monthly', 'none');

-- ---------------------------------------------------------------- accounts

create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  kind public.account_kind not null,
  institution text,
  card_mask text,
  usable boolean not null default true,
  outside_balance boolean not null default false,
  opening_cents bigint not null default 0,
  is_active boolean not null default true,
  note text,
  created_at timestamptz not null default now(),
  unique (owner_id, name)
);

create index accounts_owner_id_idx on public.accounts (owner_id);

-- ---------------------------------------------------------------- categories

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  direction public.direction not null,
  color text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (owner_id, name, direction)
);

create index categories_owner_id_idx on public.categories (owner_id);

-- ---------------------------------------------------------------- transactions

create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  occurred_on date not null default ((now() at time zone 'America/Sao_Paulo')::date),
  account_id uuid not null references public.accounts (id) on delete restrict,
  direction public.direction not null,
  amount_cents bigint not null check (amount_cents > 0),
  category_id uuid references public.categories (id) on delete set null,
  description text not null check (length(btrim(description)) > 0),
  detail text,
  source public.transaction_source not null default 'manual',
  refund_of_id uuid references public.transactions (id) on delete set null,
  is_refund boolean not null default false,
  external_hash text unique,
  created_at timestamptz not null default now(),
  constraint transactions_refund_not_self check (refund_of_id is null or refund_of_id <> id)
);

create index transactions_owner_occurred_on_idx on public.transactions (owner_id, occurred_on);
create index transactions_account_id_idx on public.transactions (account_id);
create index transactions_category_id_idx on public.transactions (category_id);
create index transactions_refund_of_id_idx on public.transactions (refund_of_id);

-- ---------------------------------------------------------------- bills

create table public.bills (
  id text primary key check (length(btrim(id)) > 0),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind public.bill_kind not null,
  description text not null check (length(btrim(description)) > 0),
  amount_min_cents bigint not null check (amount_min_cents >= 0),
  amount_max_cents bigint not null check (amount_max_cents >= 0),
  precision public.bill_precision not null,
  due_on date,
  status public.bill_status not null default 'aberto',
  recurrence public.bill_recurrence not null default 'none',
  source text,
  note text,
  priority smallint not null default 2 check (priority between 1 and 3),
  paid_transaction_id uuid references public.transactions (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint bills_amount_range check (amount_max_cents >= amount_min_cents)
);

create index bills_owner_status_due_idx on public.bills (owner_id, status, due_on);
create index bills_paid_transaction_id_idx on public.bills (paid_transaction_id);
