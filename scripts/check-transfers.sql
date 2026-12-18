-- TASK-1.3 — constraint tests for the transfers schema.
--
-- Run against a local database that has all migrations applied:
--   supabase db reset
--   ./scripts/check-transfers.sh
-- which pipes this file into the local db container:
--   docker exec -i supabase_db_mimoney psql -v ON_ERROR_STOP=1 -U postgres -d postgres
-- (`supabase db query -f` rejects multi-statement scripts, so psql is used.)
--
-- Every scenario runs in an EXPLICIT subtransaction: rejection scenarios expect a
-- `check_violation` (SQLSTATE 23514) from the immediate leg trigger or from the
-- deferred commit-time pair check (forced with SET CONSTRAINTS ALL IMMEDIATE, the
-- same code path that runs at COMMIT). All probe rows are rolled back and the
-- script leaves the database clean.
--
-- Proves:
--   1. valid pair (header + `out` leg on from_account + `in` leg on to_account,
--      same amount/date) is ACCEPTED.
--   2. single-leg transfer is REJECTED (commit-time deferred check).
--   3. divergent leg amounts are REJECTED.
--   4. same-account transfer (from_account_id = to_account_id) is REJECTED.
--   5. deleting one leg of a valid pair is REJECTED (pair cannot be split).
--   6. transfer leg marked is_refund = true is REJECTED (realized neutrality).
--   7. leg posted to the wrong account for its direction is REJECTED.
--   8. create_transfer() RPC writes header + both legs atomically and consistently.
--   9. create_transfer() RPC rejects same account / non-positive amount (rolls back).
--  10. delete_transfer() RPC removes header + both legs atomically.

do $$
declare
  v_owner constant uuid := '11111111-1111-1111-1111-111111111111';
  v_from  constant uuid := '22222222-2222-2222-2222-222222222201';
  v_to    constant uuid := '22222222-2222-2222-2222-222222222202';
  v_other constant uuid := '22222222-2222-2222-2222-222222222203';
  v_tid uuid;
  v_cnt integer;
  v_res public.transfers;
  v_ok boolean;
begin
  -- ---------------------------------------------------------------- fixtures
  insert into auth.users (id, email, aud, role, instance_id)
  values (v_owner, 'transfers-check@example.invalid', 'authenticated', 'authenticated',
          '00000000-0000-0000-0000-000000000000');

  insert into public.accounts (id, owner_id, name, kind) values
    (v_from,  v_owner, 'check-from',  'bank'),
    (v_to,    v_owner, 'check-to',    'liquidity'),
    (v_other, v_owner, 'check-other', 'cash');

  -- 1) valid pair accepted ------------------------------------------------
  begin
    set constraints all deferred;
    insert into public.transfers (owner_id, occurred_on, from_account_id, to_account_id, amount_cents, kind)
    values (v_owner, '2026-12-16', v_from, v_to, 200000, 'cdb_apply')
    returning id into v_tid;

    insert into public.transactions (owner_id, occurred_on, account_id, direction, amount_cents, description, source, transfer_id)
    values (v_owner, '2026-12-16', v_from, 'out', 200000, 'Transfer: cdb_apply', 'system', v_tid);

    insert into public.transactions (owner_id, occurred_on, account_id, direction, amount_cents, description, source, transfer_id)
    values (v_owner, '2026-12-16', v_to, 'in', 200000, 'Transfer: cdb_apply', 'system', v_tid);

    -- force the deferred commit-time pair check now
    set constraints all immediate;

    select count(*) into v_cnt from public.transactions where transfer_id = v_tid;
    if v_cnt <> 2 then
      raise exception 'valid pair expected 2 legs, got %', v_cnt;
    end if;

    select count(*) into v_cnt
    from public.transactions t
    join public.transfers tr on tr.id = t.transfer_id
    where t.transfer_id = v_tid
      and (t.is_refund
           or t.category_id is not null
           or t.amount_cents <> tr.amount_cents
           or t.occurred_on <> tr.occurred_on
           or (t.direction = 'out' and t.account_id <> tr.from_account_id)
           or (t.direction = 'in'  and t.account_id <> tr.to_account_id));
    if v_cnt <> 0 then
      raise exception 'valid pair has inconsistent legs';
    end if;

    raise notice 'PASS 1: valid transfer pair (2 legs, same amount, distinct accounts) accepted';
  exception when others then
    raise exception 'FAIL 1 (valid pair): %', sqlerrm;
  end;

  -- 2) single-leg transfer rejected at commit-time check -------------------
  begin
    set constraints all deferred;
    insert into public.transfers (owner_id, occurred_on, from_account_id, to_account_id, amount_cents, kind)
    values (v_owner, '2026-12-17', v_from, v_to, 100000, 'internal')
    returning id into v_tid;

    insert into public.transactions (owner_id, occurred_on, account_id, direction, amount_cents, description, source, transfer_id)
    values (v_owner, '2026-12-17', v_from, 'out', 100000, 'Transfer: internal', 'system', v_tid);

    -- no `in` leg: committing / flushing deferred checks must fail
    set constraints all immediate;
    raise exception 'single-leg transfer was accepted';
  exception
    when check_violation then
      raise notice 'PASS 2: single-leg transfer rejected (% )', sqlerrm;
  end;

  -- 3) divergent leg amounts rejected --------------------------------------
  begin
    set constraints all deferred;
    insert into public.transfers (owner_id, occurred_on, from_account_id, to_account_id, amount_cents, kind)
    values (v_owner, '2026-12-17', v_from, v_to, 100000, 'internal')
    returning id into v_tid;

    insert into public.transactions (owner_id, occurred_on, account_id, direction, amount_cents, description, source, transfer_id)
    values (v_owner, '2026-12-17', v_from, 'out', 100000, 'Transfer: internal', 'system', v_tid);

    insert into public.transactions (owner_id, occurred_on, account_id, direction, amount_cents, description, source, transfer_id)
    values (v_owner, '2026-12-17', v_to, 'in', 99999, 'Transfer: internal', 'system', v_tid);

    set constraints all immediate;
    raise exception 'divergent-amount transfer was accepted';
  exception
    when check_violation then
      raise notice 'PASS 3: divergent leg amounts rejected (%)', sqlerrm;
  end;

  -- 4) same-account transfer rejected --------------------------------------
  begin
    set constraints all deferred;
    insert into public.transfers (owner_id, occurred_on, from_account_id, to_account_id, amount_cents, kind)
    values (v_owner, '2026-12-17', v_from, v_from, 50000, 'internal');

    set constraints all immediate;
    raise exception 'same-account transfer was accepted';
  exception
    when check_violation then
      raise notice 'PASS 4: same-account transfer rejected (%)', sqlerrm;
  end;

  -- 5) splitting a valid pair (deleting one leg) rejected ------------------
  begin
    set constraints all deferred;
    insert into public.transfers (owner_id, occurred_on, from_account_id, to_account_id, amount_cents, kind)
    values (v_owner, '2026-12-18', v_from, v_to, 250000, 'cdb_redeem')
    returning id into v_tid;

    insert into public.transactions (owner_id, occurred_on, account_id, direction, amount_cents, description, source, transfer_id)
    values (v_owner, '2026-12-18', v_from, 'out', 250000, 'Transfer: cdb_redeem', 'system', v_tid),
           (v_owner, '2026-12-18', v_to,   'in',  250000, 'Transfer: cdb_redeem', 'system', v_tid);

    delete from public.transactions where transfer_id = v_tid and direction = 'in';

    set constraints all immediate;
    raise exception 'single-leg deletion was accepted';
  exception
    when check_violation then
      raise notice 'PASS 5: deleting one leg of a pair rejected (%)', sqlerrm;
  end;

  -- 6) refund leg rejected --------------------------------------------------
  begin
    set constraints all deferred;
    insert into public.transfers (owner_id, occurred_on, from_account_id, to_account_id, amount_cents, kind)
    values (v_owner, '2026-12-18', v_from, v_to, 30000, 'internal')
    returning id into v_tid;

    insert into public.transactions (owner_id, occurred_on, account_id, direction, amount_cents, description, source, is_refund, transfer_id)
    values (v_owner, '2026-12-18', v_from, 'out', 30000, 'Transfer: internal', 'system', true, v_tid);

    set constraints all immediate;
    raise exception 'refund transfer leg was accepted';
  exception
    when check_violation then
      raise notice 'PASS 6: transfer leg with is_refund=true rejected (%)', sqlerrm;
  end;

  -- 7) leg on wrong account for its direction rejected --------------------
  begin
    set constraints all deferred;
    insert into public.transfers (owner_id, occurred_on, from_account_id, to_account_id, amount_cents, kind)
    values (v_owner, '2026-12-18', v_from, v_to, 70000, 'internal')
    returning id into v_tid;

    insert into public.transactions (owner_id, occurred_on, account_id, direction, amount_cents, description, source, transfer_id)
    values (v_owner, '2026-12-18', v_other, 'out', 70000, 'Transfer: internal', 'system', v_tid);

    set constraints all immediate;
    raise exception 'leg on wrong account was accepted';
  exception
    when check_violation then
      raise notice 'PASS 7: transfer leg on wrong account/direction rejected (%)', sqlerrm;
  end;

  -- 8) create_transfer() RPC writes an atomic valid pair -------------------
  begin
    set constraints all deferred;
    select * into v_res
    from public.create_transfer(v_from, v_to, 200000::bigint, 'cdb_apply'::public.transfer_kind,
                                '2026-12-16'::date, 'apply CDB', v_owner);

    set constraints all immediate;

    select count(*) into v_cnt
    from public.transactions
    where transfer_id = v_res.id
      and ((direction = 'out' and account_id = v_from and amount_cents = 200000)
        or (direction = 'in'  and account_id = v_to   and amount_cents = 200000));
    if v_cnt <> 2 then
      raise exception 'create_transfer pair legs incorrect (matched %)', v_cnt;
    end if;

    select count(*) into v_cnt from public.transactions where transfer_id = v_res.id;
    if v_cnt <> 2 then
      raise exception 'create_transfer expected 2 legs, got %', v_cnt;
    end if;

    raise notice 'PASS 8: create_transfer() RPC created header + 2 legs atomically (transfer %)', v_res.id;
  exception when others then
    raise exception 'FAIL 8 (create_transfer): %', sqlerrm;
  end;

  -- 9a) create_transfer() rejects same account -----------------------------
  begin
    perform public.create_transfer(v_from, v_from, 1000::bigint, 'internal'::public.transfer_kind,
                                   '2026-12-16'::date, null, v_owner);
    raise exception 'create_transfer same account was accepted';
  exception
    when check_violation then
      raise notice 'PASS 9a: create_transfer() rejects same account (%)', sqlerrm;
  end;

  -- 9b) create_transfer() rejects non-positive amount ----------------------
  begin
    perform public.create_transfer(v_from, v_to, 0::bigint, 'internal'::public.transfer_kind,
                                   '2026-12-16'::date, null, v_owner);
    raise exception 'create_transfer zero amount was accepted';
  exception
    when check_violation then
      raise notice 'PASS 9b: create_transfer() rejects non-positive amount (%)', sqlerrm;
  end;

  -- 10) delete_transfer() removes header + both legs atomically ------------
  begin
    set constraints all deferred;
    select * into v_res
    from public.create_transfer(v_from, v_to, 12345::bigint, 'internal'::public.transfer_kind,
                                '2026-12-18'::date, 'to be deleted', v_owner);
    set constraints all immediate;
    -- back to deferred so the pair delete is judged at commit time (transfer row gone)
    set constraints all deferred;

    v_ok := public.delete_transfer(v_res.id);
    if not v_ok then
      raise exception 'delete_transfer returned false';
    end if;

    select count(*) into v_cnt from public.transactions where transfer_id = v_res.id;
    if v_cnt <> 0 then
      raise exception 'delete_transfer left % legs behind', v_cnt;
    end if;

    select count(*) into v_cnt from public.transfers where id = v_res.id;
    if v_cnt <> 0 then
      raise exception 'delete_transfer left the transfer header behind';
    end if;

    raise notice 'PASS 10: delete_transfer() removed header + both legs atomically';
  exception when others then
    raise exception 'FAIL 10 (delete_transfer): %', sqlerrm;
  end;

  -- ---------------------------------------------------------------- cleanup
  delete from public.transactions
   where transfer_id in (select id from public.transfers where owner_id = v_owner)
      or owner_id = v_owner;
  delete from public.transfers where owner_id = v_owner;
  delete from public.accounts where owner_id = v_owner;
  delete from auth.users where id = v_owner;
end;
$$;

select 'all transfer constraint checks passed (10/10)' as result;
