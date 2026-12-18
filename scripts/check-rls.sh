#!/usr/bin/env bash
# TASK-1.4 — proves the RLS posture of the local Supabase database.
#
# Prereq: `supabase db reset` (inside the repo) so migrations are applied.
#
# Proof:
#   1. pg_class.relrowsecurity = true for EVERY base table in `public`
#      (+ owner policy + owner_id trigger on each owner table, no anon policy,
#      service_role BYPASSRLS) — see scripts/check-rls.sql.
#   2. anon reads 0 rows / permission denied on every table:
#      - role-level check via psql (`set_config('role', 'anon')` is exactly what
#        PostgREST does after validating the anon JWT);
#      - plus HTTP check against local PostgREST with the local anon key when
#        the API container is running (0 rows or 401/403).
#   3. service_role (admin) reads the existing rows (role-level + HTTP when up).
#
# Keys are read from `supabase status -o env` / `.env.local` at runtime and are
# NEVER printed. Probe rows are rolled back by check-rls.sql.
#
# Note: `supabase db query -f` cannot run multi-statement scripts (prepared
# statement limitation), so psql runs inside the local db container.
set -euo pipefail
cd "$(dirname "$0")/.."

DB_CONTAINER="${SUPABASE_DB_CONTAINER:-supabase_db_mimoney}"

echo "== checks 1-5: pg_class + role-level anon/authenticated/service_role (psql) =="
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d postgres -At \
  < scripts/check-rls.sql

# ------------------------------------------------------------------ HTTP (PostgREST)
# The local API services are optional here (the postgrest image may not be
# pullable on this host); the role-level checks above cover the same grants
# and RLS policies. When the API is reachable we also prove it over HTTP with
# the real local anon / service_role keys.
API_URL="${LOCAL_SUPABASE_URL:-http://127.0.0.1:54321}"
if ! curl -s -m 2 -o /dev/null "${API_URL}/rest/v1/"; then
  echo "SKIP HTTP: local PostgREST not reachable at ${API_URL} — role-level psql checks cover anon/service_role grants+RLS"
  echo "ALL RLS CHECKS PASSED"
  exit 0
fi

ENV_OUT="$(supabase status -o env 2>/dev/null || true)"
get_env() { printf '%s\n' "$ENV_OUT" | sed -n "s/^$1=//p" | head -1 | tr -d '"'; }
ANON_KEY="${ANON_KEY:-$(get_env ANON_KEY)}"
SERVICE_KEY="${SERVICE_KEY:-$(get_env SERVICE_ROLE_KEY)}"
API_URL="${API_URL:-$(get_env API_URL)}"
if [[ -z "$ANON_KEY" || -z "$SERVICE_KEY" ]]; then
  echo "ERROR: local API is up but local anon/service_role keys were not found (supabase status -o env)" >&2
  exit 1
fi

TABLES="$(docker exec -i "$DB_CONTAINER" psql -U postgres -d postgres -At -c \
  "select relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where n.nspname='public' and c.relkind='r' order by relname")"

anon_fail=0
for t in $TABLES; do
  out="$(curl -s -m 5 -w '\n%{http_code}' \
    -H "apikey: ${ANON_KEY}" -H "Authorization: Bearer ${ANON_KEY}" \
    "${API_URL}/rest/v1/${t}?select=*" || true)"
  code="$(printf '%s' "$out" | tail -1)"
  body="$(printf '%s' "$out" | sed '$d')"
  if [[ "$code" == "401" || "$code" == "403" || "$code" == "404" || ( "$code" == "200" && "$body" == "[]" ) || ( "$code" == "200" && -z "$body" ) ]]; then
    echo "PASS http anon ${t} -> HTTP ${code}"
  else
    echo "FAIL http anon ${t} -> HTTP ${code} body=${body:0:120}" >&2
    anon_fail=1
  fi
done

svc_fail=0
for t in $TABLES; do
  if [[ "$t" == "allowed_emails" ]]; then
    # seeded allowlist row always exists
    :
  fi
  out="$(curl -s -m 5 -w '\n%{http_code}' \
    -H "apikey: ${SERVICE_KEY}" -H "Authorization: Bearer ${SERVICE_KEY}" \
    "${API_URL}/rest/v1/${t}?select=*" || true)"
  code="$(printf '%s' "$out" | tail -1)"
  body="$(printf '%s' "$out" | sed '$d')"
  if [[ "$code" == "200" ]] && printf '%s' "$body" | grep -q '^\['; then
    if [[ "$t" == "allowed_emails" ]] && [[ "$body" == "[]" ]]; then
      echo "FAIL http service_role ${t} -> empty allowlist" >&2
      svc_fail=1
    else
      echo "PASS http service_role ${t} -> HTTP 200 (rows visible; table may be empty after reset)"
    fi
  else
    echo "FAIL http service_role ${t} -> HTTP ${code} body=${body:0:120}" >&2
    svc_fail=1
  fi
done

if [[ "$anon_fail" -ne 0 || "$svc_fail" -ne 0 ]]; then
  echo "HTTP RLS CHECKS FAILED" >&2
  exit 1
fi
echo "ALL RLS CHECKS PASSED"
