-- TASK-1.3 — internal transfers as a first-class entity.
--
-- A transfer is an atomic pair of transaction legs:
--   * one `out` leg on from_account_id
--   * one `in`  leg on to_account_id
--   * same amount_cents, same occurred_on, same owner as the transfer header
--   * never an estorno (is_refund = false), never categorized (category_id is null)
--   * never part of the realized total: realized excludes `transfer_id is not null`
--     (rule §3.12 / TASK-1.5).
--
-- Integrity is enforced in layered constraints:
--   1. Table CHECKs on `transfers` (distinct accounts, positive amount) and
--      `transactions` (transfer leg cannot be is_refund nor carry a category).
--   2. A partial UNIQUE index on (transfer_id, direction) forbids two `in` legs or
--      two `out` legs for the same transfer.
--   3. An IMMEDIATE BEFORE trigger on `transactions` rejects any leg whose
--      owner/amount/occurred_on/account/direction disagrees with its `transfers` row.
--   4. DEFERRED CONSTRAINT TRIGGERS (INITIALLY DEFERRED) on `transfers` and
--      `transactions` re-check at COMMIT that every transfer has EXACTLY two legs
--      (one `in` on to_account_id, one `out` on from_account_id, same amount,
--      non-refund). Because the check is deferred, the header + both legs can be
--      inserted inside a single transaction; committing a half-written pair
--      (single leg, orphan leg, divergent amount) or deleting one leg alone fails.
--
-- Atomicity of writes therefore comes from the transaction itself:
--   * write path: public.create_transfer(...) inserts header + both legs in one
--     statement/transaction; if any part fails, the whole call rolls back.
--   * delete path: public.delete_transfer(...) removes both legs + header in one
--     transaction (single-leg deletion is rejected at commit by the constraint trigger).
-- RLS is intentionally NOT enabled here (TASK-1.4).

-- ---------------------------------------------------------------- enums

create type public.transfer_kind as enum ('cdb_apply', 'cdb_redeem', 'internal');

-- ---------------------------------------------------------------- transfers

create table public.transfers (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  occurred_on date not null default ((now() at time zone 'America/Sao_Paulo')::date),
  from_account_id uuid not null references public.accounts (id) on delete restrict,
  to_account_id uuid not null references public.accounts (id) on delete restrict,
  amount_cents bigint not null check (amount_cents > 0),
  kind public.transfer_kind not null,
  note text,
  created_at timestamptz not null default now(),
  constraint transfers_distinct_accounts check (from_account_id <> to_account_id)
);

create index transfers_owner_occurred_on_idx on public.transfers (owner_id, occurred_on);
create index transfers_from_account_id_idx on public.transfers (from_account_id);
create index transfers_to_account_id_idx on public.transfers (to_account_id);

-- ---------------------------------------------------------------- transactions.transfer_id

alter table public.transactions
  add column transfer_id uuid references public.transfers (id) on delete restrict;

create index transactions_transfer_id_idx on public.transactions (transfer_id);

-- A transfer leg is never an estorno and never carries a category (neutrality).
alter table public.transactions
  add constraint transactions_transfer_not_refund
    check (transfer_id is null or is_refund = false),
  add constraint transactions_transfer_no_category
    check (transfer_id is null or category_id is null);

-- At most one `in` leg and at most one `out` leg per transfer.
create unique index transactions_transfer_leg_uidx
  on public.transactions (transfer_id, direction)
  where transfer_id is not null;

-- ---------------------------------------------------------------- immediate leg validation

-- Rejects (at INSERT/UPDATE time) any leg that disagrees with its transfer header.
create or replace function public.transactions_validate_transfer_leg()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  t public.transfers;
begin
  if new.transfer_id is null then
    return new;
  end if;

  if new.is_refund then
    raise exception 'transfer leg % cannot be a refund (is_refund = true)', new.id
      using errcode = 'check_violation';
  end if;

  if new.category_id is not null then
    raise exception 'transfer leg % cannot carry a category', new.id
      using errcode = 'check_violation';
  end if;

  select * into t from public.transfers where id = new.transfer_id;
  if not found then
    raise exception 'transfer % not found', new.transfer_id
      using errcode = 'foreign_key_violation';
  end if;

  if new.owner_id <> t.owner_id then
    raise exception 'transfer leg % owner % must match transfer owner %',
      new.id, new.owner_id, t.owner_id
      using errcode = 'check_violation';
  end if;

  if new.amount_cents <> t.amount_cents then
    raise exception 'transfer leg % amount % must equal transfer amount %',
      new.id, new.amount_cents, t.amount_cents
      using errcode = 'check_violation';
  end if;

  if new.occurred_on <> t.occurred_on then
    raise exception 'transfer leg % date % must equal transfer date %',
      new.id, new.occurred_on, t.occurred_on
      using errcode = 'check_violation';
  end if;

  if new.direction = 'out' and new.account_id <> t.from_account_id then
    raise exception 'transfer `out` leg % must use from_account_id %',
      new.id, t.from_account_id
      using errcode = 'check_violation';
  end if;

  if new.direction = 'in' and new.account_id <> t.to_account_id then
    raise exception 'transfer `in` leg % must use to_account_id %',
      new.id, t.to_account_id
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create trigger transactions_validate_transfer_leg
  before insert or update on public.transactions
  for each row execute function public.transactions_validate_transfer_leg();

-- ---------------------------------------------------------------- deferred pair check

-- Asserts that a transfer (if it still exists) has exactly two consistent legs.
-- Called at COMMIT time from deferred constraint triggers.
create or replace function public.transfers_check_pair(p_transfer_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  t public.transfers;
  v_total integer;
  v_in integer;
  v_out integer;
begin
  select * into t from public.transfers where id = p_transfer_id;
  if not found then
    -- Transfer header removed in this same transaction (delete_transfer removes
    -- both legs first; the FK restrict prevents orphan legs).
    return;
  end if;

  select count(*),
         count(*) filter (where direction = 'in'),
         count(*) filter (where direction = 'out')
    into v_total, v_in, v_out
  from public.transactions
  where transfer_id = p_transfer_id;

  if v_total <> 2 or v_in <> 1 or v_out <> 1 then
    raise exception 'transfer % must have exactly 2 legs (1 in, 1 out), found % (% in, % out)',
      p_transfer_id, v_total, v_in, v_out
      using errcode = 'check_violation';
  end if;

  if exists (
    select 1
    from public.accounts a
    where a.id in (t.from_account_id, t.to_account_id)
      and a.owner_id <> t.owner_id
  ) then
    raise exception 'transfer % accounts must belong to owner %', p_transfer_id, t.owner_id
      using errcode = 'check_violation';
  end if;

  if not exists (
    select 1
    from public.transactions
    where transfer_id = p_transfer_id
      and direction = 'out'
      and account_id = t.from_account_id
      and amount_cents = t.amount_cents
      and occurred_on = t.occurred_on
      and is_refund = false
  ) then
    raise exception 'transfer % is missing its `out` leg on from_account_id %', p_transfer_id, t.from_account_id
      using errcode = 'check_violation';
  end if;

  if not exists (
    select 1
    from public.transactions
    where transfer_id = p_transfer_id
      and direction = 'in'
      and account_id = t.to_account_id
      and amount_cents = t.amount_cents
      and occurred_on = t.occurred_on
      and is_refund = false
  ) then
    raise exception 'transfer % is missing its `in` leg on to_account_id %', p_transfer_id, t.to_account_id
      using errcode = 'check_violation';
  end if;
end;
$$;

create or replace function public.transfers_assert_pair_trg()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    perform public.transfers_check_pair(old.id);
  else
    perform public.transfers_check_pair(new.id);
    if tg_op = 'UPDATE' and old.id <> new.id then
      perform public.transfers_check_pair(old.id);
    end if;
  end if;
  return null;
end;
$$;

create or replace function public.transactions_assert_transfer_pair_trg()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    if old.transfer_id is not null then
      perform public.transfers_check_pair(old.transfer_id);
    end if;
  else
    if new.transfer_id is not null then
      perform public.transfers_check_pair(new.transfer_id);
    end if;
    if tg_op = 'UPDATE' and old.transfer_id is not null
       and old.transfer_id is distinct from new.transfer_id then
      perform public.transfers_check_pair(old.transfer_id);
    end if;
  end if;
  return null;
end;
$$;

create constraint trigger transfers_assert_pair_deferred
  after insert or update on public.transfers
  deferrable initially deferred
  for each row execute function public.transfers_assert_pair_trg();

create constraint trigger transactions_assert_transfer_pair_deferred
  after insert or update or delete on public.transactions
  deferrable initially deferred
  for each row execute function public.transactions_assert_transfer_pair_trg();

-- ---------------------------------------------------------------- atomic write RPCs

-- Creates a transfer header + both legs in a single transaction. Any failure
-- (invalid account, same account, non-positive amount, ...) rolls the whole
-- pair back, so a transfer never exists half-written.
create or replace function public.create_transfer(
  p_from_account_id uuid,
  p_to_account_id uuid,
  p_amount_cents bigint,
  p_kind public.transfer_kind,
  p_occurred_on date default null,
  p_note text default null,
  p_owner_id uuid default null
)
returns public.transfers
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_owner uuid := coalesce(p_owner_id, auth.uid());
  v_date date := coalesce(p_occurred_on, (now() at time zone 'America/Sao_Paulo')::date);
  v_transfer public.transfers;
  v_description text;
begin
  if p_from_account_id = p_to_account_id then
    raise exception 'transfer requires distinct accounts'
      using errcode = 'check_violation';
  end if;

  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'transfer amount_cents must be positive, got %', p_amount_cents
      using errcode = 'check_violation';
  end if;

  if v_owner is null then
    select owner_id into v_owner from public.accounts where id = p_from_account_id;
  end if;

  if v_owner is null or not exists (
    select 1 from public.accounts where id = p_from_account_id and owner_id = v_owner
  ) or not exists (
    select 1 from public.accounts where id = p_to_account_id and owner_id = v_owner
  ) then
    raise exception 'transfer accounts must exist and belong to the same owner'
      using errcode = 'foreign_key_violation';
  end if;

  insert into public.transfers (
    owner_id, occurred_on, from_account_id, to_account_id, amount_cents, kind, note
  ) values (
    v_owner, v_date, p_from_account_id, p_to_account_id, p_amount_cents, p_kind, p_note
  )
  returning * into v_transfer;

  v_description := 'Transfer: ' || p_kind::text;

  insert into public.transactions (
    owner_id, occurred_on, account_id, direction, amount_cents, description, detail, source, transfer_id
  ) values (
    v_owner, v_date, p_from_account_id, 'out', p_amount_cents, v_description, p_note, 'system', v_transfer.id
  );

  insert into public.transactions (
    owner_id, occurred_on, account_id, direction, amount_cents, description, detail, source, transfer_id
  ) values (
    v_owner, v_date, p_to_account_id, 'in', p_amount_cents, v_description, p_note, 'system', v_transfer.id
  );

  return v_transfer;
end;
$$;

-- Deletes both legs and the header in a single transaction (atomic pair delete).
create or replace function public.delete_transfer(p_transfer_id uuid)
returns boolean
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  -- FK on transactions.transfer_id is ON DELETE RESTRICT, so legs go first.
  delete from public.transactions where transfer_id = p_transfer_id;
  delete from public.transfers where id = p_transfer_id;
  return found;
end;
$$;

revoke all on function public.create_transfer(uuid, uuid, bigint, public.transfer_kind, date, text, uuid) from public;
revoke all on function public.create_transfer(uuid, uuid, bigint, public.transfer_kind, date, text, uuid) from anon;
grant execute on function public.create_transfer(uuid, uuid, bigint, public.transfer_kind, date, text, uuid)
  to authenticated, service_role;

revoke all on function public.delete_transfer(uuid) from public;
revoke all on function public.delete_transfer(uuid) from anon;
grant execute on function public.delete_transfer(uuid) to authenticated, service_role;
