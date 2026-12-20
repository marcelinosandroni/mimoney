-- TASK t_9bcba16c — optional per-user assistant AI provider settings.
--
-- One row per auth user. When `api_key` is present it overrides the
-- deployment-level provider (OPENCODE_GO_API_KEY / AI_API_KEY) for that user's
-- assistant; without a row the env provider is used, and without either the
-- assistant answers with the deterministic rules engine.
--
-- Privacy: keyed by user_id (PK, default auth.uid()), immutable (trigger);
-- RLS owner-only; anon has zero privileges. `api_key` is read server-side only
-- and never serialized to the browser (the settings UI shows only status).

create table public.user_ai_settings (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  provider text not null default 'opencode-go'
    check (provider in ('opencode-go', 'openai-compatible')),
  model text check (model is null or length(btrim(model)) between 1 and 120),
  base_url text check (
    base_url is null or (length(base_url) <= 300 and btrim(base_url) ~ '^https?://\S+$')
  ),
  api_key text not null check (length(btrim(api_key)) between 8 and 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.user_ai_settings enable row level security;
alter table public.user_ai_settings force row level security;

drop trigger if exists user_ai_settings_enforce_user_id on public.user_ai_settings;
create trigger user_ai_settings_enforce_user_id
  before insert or update on public.user_ai_settings
  for each row execute function public.enforce_profile_user_id();

drop policy if exists user_ai_settings_self_all on public.user_ai_settings;
create policy user_ai_settings_self_all on public.user_ai_settings
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

revoke all on public.user_ai_settings from public, anon;
grant select, insert, update, delete on public.user_ai_settings to authenticated;
grant all on public.user_ai_settings to service_role;
