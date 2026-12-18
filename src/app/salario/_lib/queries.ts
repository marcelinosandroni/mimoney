import "server-only";

import { createSupabaseServerClient } from "@/lib/server/supabase/server";
import { type PayrollRunDetail, parseDetail } from "./detail";

export type { PayrollRunDetail };

export interface PayrollRunRow {
  id: string;
  competence: string;
  grossCents: number;
  valeCents: number;
  inssCents: number;
  irrfCents: number;
  healthCents: number;
  dentalCents: number;
  otherDeductionsCents: number;
  netCents: number;
  detail: PayrollRunDetail | null;
  createdAt: string;
}

interface RawPayrollRunRow {
  id: string;
  competence: string;
  gross_cents: number | string;
  vale_cents: number | string;
  inss_cents: number | string;
  irrf_cents: number | string;
  health_cents: number | string;
  dental_cents: number | string;
  other_deductions_cents: number | string;
  net_cents: number | string;
  detail: unknown;
  created_at: string;
}

const RUN_COLUMNS =
  "id, competence, gross_cents, vale_cents, inss_cents, irrf_cents, health_cents, dental_cents, other_deductions_cents, net_cents, detail, created_at";

function toCents(value: number | string): number {
  return typeof value === "number" ? value : Number(value);
}

function mapRun(row: RawPayrollRunRow): PayrollRunRow {
  return {
    id: row.id,
    competence: row.competence,
    grossCents: toCents(row.gross_cents),
    valeCents: toCents(row.vale_cents),
    inssCents: toCents(row.inss_cents),
    irrfCents: toCents(row.irrf_cents),
    healthCents: toCents(row.health_cents),
    dentalCents: toCents(row.dental_cents),
    otherDeductionsCents: toCents(row.other_deductions_cents),
    netCents: toCents(row.net_cents),
    detail: parseDetail(row.detail),
    createdAt: row.created_at,
  };
}

/** Reads the owner's payroll runs newest first (RLS-scoped cookie session). */
export async function listPayrollRuns(limit = 24): Promise<PayrollRunRow[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("payroll_runs")
    .select(RUN_COLUMNS)
    .order("competence", { ascending: false })
    .limit(limit)
    .returns<RawPayrollRunRow[]>();

  if (error) {
    throw new Error(`Falha ao carregar histórico de salário: ${error.message}`);
  }
  return (data ?? []).map(mapRun);
}
