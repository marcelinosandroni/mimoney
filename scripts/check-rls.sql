-- TASK-1.4 — RLS posture proof for every table in `public`.
--
-- Run against a local database with all migrations applied:
--   supabase db reset
--   ./scripts/check-rls.sh
--
-- The whole probe runs in ONE transaction that is ROLLED BACK at the end, so
-- no fixture rows survive. Role switching mirrors exactly what PostgREST does
-- per request: `set_config('role', <role>, true)` + `request.jwt.claims`.
--
-- Proves:
--   1. pg_class.relrowsecurity = true on EVERY base table in public, no policy
--      targets `anon`, service_role has BYPASSRLS, and every owner table has
--      an owner policy + owner_id trigger.
--   2. role `anon` reads 0 rows or gets permission denied on every table, and
--      cannot execute the helper functions / RPCs.
--   3. role `authenticated` with the allowlisted owner e-mail reads ONLY its
--      own rows (never foreign rows); non-allowlisted users read 0 rows
--      (even when spoofing the owner e-mail claim); authenticated role has no
--      access to foreign owner rows.
--   4. role `service_role` reads rows from every table (bypasses RLS).
--   5. owner_id trigger: authenticated insert without owner_id defaults to
--      auth.uid(); foreign owner_id insert and owner_id UPDATE rejected.

begin;

-- ---------------------------------------------------------------- fixtures (as postgres)
do $$
declare
  v_owner constant uuid := '33333333-3333-3333-3333-333333333331';
  v_other constant uuid := '33333333-3333-3333-3333-333333333332';
  v_email text;
  v_acct_a uuid;
  v_acct_b uuid;
  v_tx uuid;
  v_tr public.transfers;
begin
  select email into v_email from public.allowed_emails order by email limit 1;
  if v_email is null then
    raise exception 'allowed_emails is empty — owner allowlist was not seeded';
  end if;

  insert into auth.users (id, email, aud, role, instance_id) values
    (v_owner, v_email, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
    (v_other, 'rls-probe-other@example.invalid', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000')
  on conflict (id) do nothing;

  insert into public.accounts (owner_id, name, kind)
  values (v_owner, 'rls-probe-bank', 'bank') returning id into v_acct_a;
  insert into public.accounts (owner_id, name, kind)
  values (v_owner, 'rls-probe-cash', 'cash') returning id into v_acct_b;

  insert into public.categories (owner_id, name, direction)
  values (v_owner, 'rls-probe-cat', 'out');

  insert into public.transactions (owner_id, account_id, direction, amount_cents, description)
  values (v_owner, v_acct_a, 'out', 1234, 'rls probe tx') returning id into v_tx;

  insert into public.bills (id, owner_id, kind, description, amount_min_cents, amount_max_cents, precision)
  values ('rls-probe-bill', v_owner, 'pagar', 'rls probe bill', 100, 100, 'exact');

  insert into public.import_batches (owner_id, kind, filename, file_sha256)
  values (v_owner, 'caixa', 'rls-probe.csv', 'deadbeef');

  insert into public.payroll_settings (owner_id, gross_cents)
  values (v_owner, 100000);

  insert into public.payroll_runs (owner_id, competence, gross_cents, net_cents)
  values (v_owner, '2026-12-01', 100000, 100000);

  select * into v_tr from public.create_transfer(
    v_acct_a, v_acct_b, 1000::bigint, 'internal'::public.transfer_kind,
    '2026-12-18'::date, 'rls probe transfer', v_owner
  );

  -- A second owner's rows (must never be visible to v_owner / intruders).
  insert into public.categories (owner_id, name, direction)
  values (v_other, 'rls-probe-cat-other', 'in');
end;
$$;

-- ---------------------------------------------------------------- 1) pg_class + catalog posture
do $$
declare
  v_total integer;
  v_missing text;
  v_bad text;
  v_tables constant text[] := array[
    'accounts', 'categories', 'transactions', 'bills',
    'import_batches', 'payroll_settings', 'payroll_runs', 'transfers'
  ];
  t text;
begin
  select count(*) into v_total
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r';

  select string_agg(c.relname, ', ' order by c.relname) into v_missing
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;

  if v_total < 9 then
    raise exception 'expected at least 9 base tables in public, found %', v_total;
  end if;
  if v_missing is not null then
    raise exception 'tables in public WITHOUT relrowsecurity: %', v_missing;
  end if;

  select string_agg(policyname, ', ') into v_bad
  from pg_policies
  where schemaname = 'public' and 'anon' = any(roles);
  if v_bad is not null then
    raise exception 'policies targeting anon found: %', v_bad;
  end if;

  if not exists (select 1 from pg_roles where rolname = 'service_role' and rolbypassrls) then
    raise exception 'service_role is missing BYPASSRLS';
  end if;

  foreach t in array v_tables loop
    if not exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = t
        and policyname = t || '_owner_all'
        and 'authenticated' = any(roles)
    ) then
      raise exception 'missing owner policy on public.%', t;
    end if;
    if not exists (
      select 1 from pg_trigger tg
      join pg_class c on c.oid = tg.tgrelid
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = t
        and tg.tgname = t || '_enforce_owner_id'
        and not tg.tgisinternal
    ) then
      raise exception 'missing owner_id trigger on public.%', t;
    end if;
  end loop;

  raise notice 'PASS 1: relrowsecurity=true on all % base tables in public; no anon policies; service_role BYPASSRLS; owner policy+trigger on all % owner tables',
    v_total, array_length(v_tables, 1);
end;
$$;

-- ---------------------------------------------------------------- 2) anon: 0 rows or permission denied
do $$
declare
  t text;
  n bigint;
  tables constant text[] := array[
    'accounts', 'categories', 'transactions', 'bills',
    'import_batches', 'payroll_settings', 'payroll_runs', 'transfers',
    'allowed_emails'
  ];
begin
  foreach t in array tables loop
    begin
      perform set_config('role', 'anon', true);
      perform set_config('request.jwt.claims', '{"role":"anon"}', true);
      execute format('select count(*) from public.%I', t) into n;
      perform set_config('role', 'postgres', true);
      if n <> 0 then
        raise exception 'anon read % rows from public.%', n, t;
      end if;
      raise notice 'PASS 2: anon public.% -> 0 rows', t;
    exception when insufficient_privilege then
      raise notice 'PASS 2: anon public.% -> permission denied', t;
    end;
  end loop;

  -- anon cannot execute helpers / RPCs either
  begin
    perform set_config('role', 'anon', true);
    perform public.is_owner();
    raise exception 'anon executed public.is_owner()';
  exception when insufficient_privilege then
    raise notice 'PASS 2: anon public.is_owner() -> permission denied';
  end;

  begin
    perform set_config('role', 'anon', true);
    perform public.is_allowed_email('nobody@example.invalid');
    raise exception 'anon executed public.is_allowed_email()';
  exception when insufficient_privilege then
    raise notice 'PASS 2: anon public.is_allowed_email() -> permission denied';
  end;
end;
$$;

-- ---------------------------------------------------------------- 3) authenticated: owner rows only
do $$
declare
  v_owner constant uuid := '33333333-3333-3333-3333-333333333331';
  v_other constant uuid := '33333333-3333-3333-3333-333333333332';
  v_email text;
  t text;
  n bigint;
  v_foreign bigint;
  tables constant text[] := array[
    'accounts', 'categories', 'transactions', 'bills',
    'import_batches', 'payroll_settings', 'payroll_runs', 'transfers'
  ];
begin
  select email into v_email from public.allowed_emails order by email limit 1;

  -- 3a) allowlisted owner reads only its own rows
  begin
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', v_owner, 'email', v_email, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);

    foreach t in array tables loop
      execute format(
        'select count(*), count(*) filter (where owner_id <> %L) from public.%I',
        v_owner, t
      ) into n, v_foreign;
      if n < 1 then
        raise exception 'authenticated owner read 0 rows from public.%', t;
      end if;
      if v_foreign <> 0 then
        raise exception 'authenticated owner saw % foreign rows in public.%', v_foreign, t;
      end if;
    end loop;

    select count(*) into n from public.allowed_emails;
    if n <> 1 then
      raise exception 'authenticated owner read % allowlist rows (expected 1)', n;
    end if;

    perform set_config('role', 'postgres', true);
    raise notice 'PASS 3a: allowlisted authenticated owner reads only own rows on all % tables + own allowlist row',
      array_length(tables, 1);
  exception when others then
    perform set_config('role', 'postgres', true);
    raise;
  end;

  -- 3b) authenticated user NOT in allowlist reads 0 rows everywhere
  begin
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', v_other, 'email', 'intruder@example.invalid', 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);

    foreach t in array tables loop
      execute format('select count(*) from public.%I', t) into n;
      if n <> 0 then
        raise exception 'non-allowlisted user read % rows from public.%', n, t;
      end if;
    end loop;

    select count(*) into n from public.allowed_emails;
    if n <> 0 then
      raise exception 'non-allowlisted user read % allowlist rows', n;
    end if;

    perform set_config('role', 'postgres', true);
    raise notice 'PASS 3b: non-allowlisted authenticated user reads 0 rows on all % tables', array_length(tables, 1);
  exception when others then
    perform set_config('role', 'postgres', true);
    raise;
  end;

  -- 3c) spoofing the owner e-mail claim with a foreign sub reads 0 rows
  -- (sub has no owned rows, and is_owner() only filters — owner_id must equal auth.uid()).
  begin
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', '33333333-3333-3333-3333-333333333333', 'email', v_email, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);

    foreach t in array tables loop
      execute format('select count(*) from public.%I', t) into n;
      if n <> 0 then
        raise exception 'spoofed-email user read % rows from public.%', n, t;
      end if;
    end loop;

    perform set_config('role', 'postgres', true);
    raise notice 'PASS 3c: spoofed owner e-mail with foreign sub reads 0 rows everywhere';
  exception when others then
    perform set_config('role', 'postgres', true);
    raise;
  end;

  perform set_config('request.jwt.claims', '', true);
end;
$$;

-- ---------------------------------------------------------------- 4) service_role reads everything
do $$
declare
  t text;
  n bigint;
  tables constant text[] := array[
    'accounts', 'categories', 'transactions', 'bills',
    'import_batches', 'payroll_settings', 'payroll_runs', 'transfers',
    'allowed_emails'
  ];
begin
  begin
    perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
    perform set_config('role', 'service_role', true);

    foreach t in array tables loop
      execute format('select count(*) from public.%I', t) into n;
      if n < 1 then
        raise exception 'service_role read 0 rows from public.%', t;
      end if;
    end loop;

    perform set_config('role', 'postgres', true);
    raise notice 'PASS 4: service_role reads rows from all % public tables', array_length(tables, 1);
  exception when others then
    perform set_config('role', 'postgres', true);
    raise;
  end;

  perform set_config('request.jwt.claims', '', true);
end;
$$;

-- ---------------------------------------------------------------- 5) owner_id trigger
do $$
declare
  v_owner constant uuid := '33333333-3333-3333-3333-333333333331';
  v_other constant uuid := '33333333-3333-3333-3333-333333333332';
  v_email text;
  v_new_id uuid;
  v_new_owner uuid;
begin
  select email into v_email from public.allowed_emails order by email limit 1;

  begin
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', v_owner, 'email', v_email, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);

    -- insert without owner_id -> filled with auth.uid()
    insert into public.accounts (name, kind)
    values ('rls-probe-trigger-default', 'cash')
    returning id, owner_id into v_new_id, v_new_owner;

    if v_new_owner <> v_owner then
      raise exception 'owner_id default expected %, got %', v_owner, v_new_owner;
    end if;

    -- insert with foreign owner_id -> rejected by trigger (not just RLS)
    begin
      insert into public.accounts (owner_id, name, kind)
      values (v_other, 'rls-probe-spoof', 'cash');
      raise exception 'spoofed owner_id insert was accepted';
    exception when insufficient_privilege then
      if sqlerrm not like '%owner_id must equal auth.uid()%' then
        raise exception 'spoofed insert failed for the wrong reason: %', sqlerrm;
      end if;
    end;

    -- update owner_id -> rejected (immutable)
    begin
      update public.accounts set owner_id = v_other where id = v_new_id;
      raise exception 'owner_id update was accepted';
    exception when check_violation then
      if sqlerrm not like '%owner_id is immutable%' then
        raise exception 'owner_id update failed for the wrong reason: %', sqlerrm;
      end if;
    end;

    -- non-allowlisted authenticated insert -> rejected by RLS
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', v_other, 'email', 'intruder@example.invalid', 'role', 'authenticated')::text, true);
    begin
      insert into public.accounts (name, kind)
      values ('rls-probe-intruder', 'cash');
      raise exception 'non-allowlisted insert was accepted';
    exception when insufficient_privilege then
      null;
    end;

    perform set_config('role', 'postgres', true);
    perform set_config('request.jwt.claims', '', true);
    raise notice 'PASS 5: owner_id defaults to auth.uid(); spoofed insert/update and non-allowlisted insert rejected';
  exception when others then
    perform set_config('role', 'postgres', true);
    perform set_config('request.jwt.claims', '', true);
    raise;
  end;
end;
$$;

-- Everything above is probe data — leave the database clean.
rollback;

select 'all RLS checks passed (5/5)' as result;
