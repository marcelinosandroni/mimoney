-- Assistant write tools: per-user monthly budgets (orçamentos).
-- One row per (owner, category or general, month). RLS scoped to auth.uid().

create table public.budgets (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  category_id uuid references public.categories (id) on delete cascade,
  month date not null check (date_trunc('month', month)::date = month),
  amount_cents bigint not null check (amount_cents > 0),
  note text,
  created_at timestamptz not null default now()
);

create index budgets_owner_month_idx on public.budgets (owner_id, month);

create unique index budgets_owner_category_month_uidx
  on public.budgets (owner_id, coalesce(category_id, '00000000-0000-0000-0000-000000000000'::uuid), month);

alter table public.budgets enable row level security;
alter table public.budgets force row level security;

create policy budgets_owner_all on public.budgets
  for all to authenticated
  using (owner_id = auth.uid() and public.is_owner())
  with check (owner_id = auth.uid() and public.is_owner());

-- A budget's category must belong to the same user (no cross-user reference).
create or replace function public.budgets_enforce_owner_refs()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if new.category_id is not null and not exists (
    select 1 from public.categories c
    where c.id = new.category_id and c.owner_id = new.owner_id
  ) then
    raise exception 'budget category % does not belong to the budget owner', new.category_id
      using errcode = 'foreign_key_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists budgets_enforce_owner_refs on public.budgets;
create trigger budgets_enforce_owner_refs
  before insert or update on public.budgets
  for each row execute function public.budgets_enforce_owner_refs();

-- TRUNCATE bypasses RLS; never grant it to the browser roles.
revoke all on public.budgets from public, anon;
revoke truncate, references, trigger on public.budgets from authenticated;
grant select, insert, update, delete on public.budgets to authenticated;
grant all on public.budgets to service_role;
