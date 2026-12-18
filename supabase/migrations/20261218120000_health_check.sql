-- Health probe for GET /api/health.
-- A real Postgres round-trip: the route calls rpc('health_check') with the
-- service_role key and answers 200 {"db":"ok"} only when this returns 'ok'.
-- Only service_role may execute it — the browser (anon/authenticated) cannot.

create or replace function public.health_check()
returns text
language sql
stable
security invoker
set search_path = pg_catalog
as $$
  select 'ok'::text
  where current_database() is not null
$$;

revoke all on function public.health_check() from public;
revoke all on function public.health_check() from anon, authenticated;
grant execute on function public.health_check() to service_role;
