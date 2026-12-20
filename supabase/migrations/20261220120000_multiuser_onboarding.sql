-- TASK t_7d4984d7 — multiuser onboarding profile + per-user RLS.
--
-- Adds `public.user_profiles` (one row per auth user, created by the first-login
-- onboarding flow) and opens the existing owner tables to every authenticated
-- user for THEIR OWN rows only (`owner_id = auth.uid()`).
--
-- Why: the app was single-owner (`is_owner()` allowlist). In `multiuser` mode
-- (AUTH_MODE=multiuser, gated at login/callback/proxy) any e-mail may sign in;
-- every row stays isolated by RLS on `owner_id = auth.uid()`.
--
-- Privacy: `user_profiles` is keyed by `user_id` (PK, default auth.uid()) and
-- the trigger makes it immutable. Every policy is owner-scoped; anon keeps
-- zero table privileges.

-- ------------------------------------------------------------- user_profiles

create type public.marital_status as enum ('single', 'married', 'stable_union', 'other');
create type public.notification_channel as enum ('email', 'whatsapp', 'in_app', 'none');

create table public.user_profiles (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  display_name text check (display_name is null or length(btrim(display_name)) between 1 and 80),
  age smallint check (age is null or age between 10 and 130),
  marital_status public.marital_status,
  household_size smallint check (household_size is null or household_size between 1 and 50),
  income_contributors text check (income_contributors is null or length(income_contributors) <= 300),
  monthly_income_cents bigint check (monthly_income_cents is null or monthly_income_cents >= 0),
  goals text[] not null default '{}'::text[],
  notification_preference public.notification_channel not null default 'in_app',
  onboarding_completed_at timestamptz,
  onboarding_skipped_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_profiles_onboarding_state_chk check (
    not (onboarding_completed_at is not null and onboarding_skipped_at is not null)
  )
);

alter table public.user_profiles enable row level security;
alter table public.user_profiles force row level security;

create or replace function public.enforce_profile_user_id()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'UPDATE' then
    if new.user_id is distinct from old.user_id then
      raise exception 'user_id is immutable (row %, % -> %)', old.user_id, old.user_id, new.user_id
        using errcode = 'check_violation';
    end if;
    new.updated_at := now();
    return new;
  end if;

  if new.user_id is null then
    new.user_id := auth.uid();
  end if;
  if new.user_id is null then
    raise exception 'user_id is required (auth.uid() is null)'
      using errcode = 'not_null_violation';
  end if;
  if auth.uid() is not null and new.user_id <> auth.uid() then
    raise exception 'user_id must equal auth.uid()'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;

drop trigger if exists user_profiles_enforce_user_id on public.user_profiles;
create trigger user_profiles_enforce_user_id
  before insert or update on public.user_profiles
  for each row execute function public.enforce_profile_user_id();

drop policy if exists user_profiles_self_all on public.user_profiles;
create policy user_profiles_self_all on public.user_profiles
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

revoke all on public.user_profiles from public, anon;
grant select, insert, update, delete on public.user_profiles to authenticated;
grant all on public.user_profiles to service_role;

revoke execute on function public.enforce_profile_user_id() from public, anon;

-- --------------------------------------------- per-user (self) RLS policies
-- Every owner table moves from `owner_id = auth.uid() and is_owner()` to
-- `owner_id = auth.uid()`: an authenticated user can only ever reach its own
-- rows; the owner allowlist stays enforced at the app login boundary in
-- single-owner deployments (AUTH_MODE=allowlist, the default).

do $$
declare
  t text;
  owner_tables constant text[] := array[
    'accounts', 'categories', 'transactions', 'bills',
    'import_batches', 'payroll_settings', 'payroll_runs', 'transfers',
    'mcp_tokens'
  ];
begin
  foreach t in array owner_tables loop
    execute format('drop policy if exists %I on public.%I', t || '_owner_all', t);
    execute format('drop policy if exists %I on public.%I', t || '_self_all', t);
    execute format(
      'create policy %I on public.%I for all to authenticated '
      'using (owner_id = auth.uid()) '
      'with check (owner_id = auth.uid())',
      t || '_self_all', t
    );
  end loop;
end;
$$;

-- Read-only audit/idempotency tables: same per-user scoping, still SELECT only.
drop policy if exists audit_log_owner_select on public.audit_log;
drop policy if exists audit_log_self_select on public.audit_log;
create policy audit_log_self_select on public.audit_log
  for select to authenticated
  using (owner_id = auth.uid());

drop policy if exists mcp_idempotency_owner_select on public.mcp_idempotency;
drop policy if exists mcp_idempotency_self_select on public.mcp_idempotency;
create policy mcp_idempotency_self_select on public.mcp_idempotency
  for select to authenticated
  using (owner_id = auth.uid());
