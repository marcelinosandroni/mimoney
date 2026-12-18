#!/usr/bin/env bash
# TASK-1.3 — runs scripts/check-transfers.sql against the local Supabase Postgres.
# Prereq: `supabase db reset` (inside the repo) so migrations are applied.
# Note: `supabase db query -f` cannot execute multi-statement scripts
# ("cannot insert multiple commands into a prepared statement"), so we use psql
# inside the local db container.
set -euo pipefail
cd "$(dirname "$0")/.."
DB_CONTAINER="${SUPABASE_DB_CONTAINER:-supabase_db_mimoney}"
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d postgres \
  < scripts/check-transfers.sql
