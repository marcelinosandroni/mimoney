-- TASK-1.2 — import_batches: one row per CSV import run (dedupe report).
-- RLS is intentionally NOT enabled here (TASK-1.4).

create type public.import_kind as enum ('caixa', 'alelo');

create table public.import_batches (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind public.import_kind not null,
  filename text not null check (length(btrim(filename)) > 0),
  file_sha256 text not null,
  lines integer not null default 0 check (lines >= 0),
  imported integer not null default 0 check (imported >= 0),
  duplicates integer not null default 0 check (duplicates >= 0),
  errors jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create index import_batches_owner_created_idx on public.import_batches (owner_id, created_at desc);
create index import_batches_file_sha256_idx on public.import_batches (file_sha256);
