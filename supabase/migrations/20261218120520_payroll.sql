-- TASK-1.2 — payroll_settings + payroll_runs: net-salary config and run history.
-- Money is stored in cents as BIGINT (never float/numeric); competence is a
-- month-granularity plain `date` (America/Sao_Paulo calendar).
-- RLS is intentionally NOT enabled here (TASK-1.4).

create table public.payroll_settings (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  gross_cents bigint not null check (gross_cents > 0),
  vale_cents bigint not null default 0 check (vale_cents >= 0),
  health_cents bigint not null default 0 check (health_cents >= 0),
  dental_cents bigint not null default 0 check (dental_cents >= 0),
  other_deductions_cents bigint not null default 0 check (other_deductions_cents >= 0),
  dependents smallint not null default 0 check (dependents between 0 and 20),
  inss_table jsonb not null default '[]'::jsonb,
  irrf_table jsonb not null default '[]'::jsonb,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Single active settings row per owner.
create unique index payroll_settings_owner_active_uidx
  on public.payroll_settings (owner_id)
  where is_active;

create index payroll_settings_owner_id_idx on public.payroll_settings (owner_id);

create table public.payroll_runs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  competence date not null,
  gross_cents bigint not null check (gross_cents >= 0),
  vale_cents bigint not null default 0 check (vale_cents >= 0),
  inss_cents bigint not null default 0 check (inss_cents >= 0),
  irrf_cents bigint not null default 0 check (irrf_cents >= 0),
  health_cents bigint not null default 0 check (health_cents >= 0),
  dental_cents bigint not null default 0 check (dental_cents >= 0),
  other_deductions_cents bigint not null default 0 check (other_deductions_cents >= 0),
  net_cents bigint not null check (net_cents >= 0),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint payroll_runs_competence_first_day
    check (competence = date_trunc('month', competence)::date),
  constraint payroll_runs_net_matches_parts
    check (
      net_cents = gross_cents - vale_cents - inss_cents - irrf_cents
        - health_cents - dental_cents - other_deductions_cents
    ),
  unique (owner_id, competence)
);

create index payroll_runs_owner_competence_idx on public.payroll_runs (owner_id, competence desc);
