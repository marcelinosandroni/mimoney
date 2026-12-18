"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { computePayroll } from "@/lib/domain/payroll";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";
import { requireSalarioOwner } from "./_lib/owner";
import { type PayrollActionState, parsePayrollForm } from "./_lib/schema";

const SALARIO_PATH = "/salario";

function describeDbError(error: { code?: string | null }): string {
  switch (error.code) {
    case "23505":
      return "Já existe um run para essa competência.";
    case "23514":
      return "Os valores não respeitam as regras do holerite.";
    case "42501":
      return "Sem permissão para salvar o holerite.";
    default:
      return "Não foi possível salvar o holerite. Tente novamente.";
  }
}

/**
 * Computes the net salary with `computePayroll` (domain — the only place the
 * math lives) and upserts one `payroll_runs` row for the competence (one run
 * per month: re-saving the same competence replaces it). Order:
 * auth → parse form → domain → authenticated Supabase client under RLS →
 * revalidate/redirect.
 */
export async function savePayrollRunAction(
  _previous: PayrollActionState,
  formData: FormData,
): Promise<PayrollActionState> {
  const owner = await requireSalarioOwner();

  const parsed = parsePayrollForm(formData);
  if (!parsed.success) {
    return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  }

  const input = parsed.data;
  const result = computePayroll({
    grossCents: input.grossCents,
    valeCents: input.valeCents,
    dependents: input.dependents,
    healthCents: input.healthCents,
    dentalCents: input.dentalCents,
    irrfMode: input.irrfMode,
  });

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.from("payroll_runs").upsert(
    {
      owner_id: owner.id,
      competence: input.competence,
      gross_cents: result.grossCents,
      vale_cents: result.valeCents,
      inss_cents: result.inssCents,
      irrf_cents: result.irrfCents,
      health_cents: result.healthCents,
      dental_cents: result.dentalCents,
      other_deductions_cents: result.otherDeductionsCents,
      net_cents: result.netCents,
      detail: result,
    },
    { onConflict: "owner_id,competence" },
  );

  if (error) {
    console.error("[salario] save failed:", error.code, error.message);
    return { ok: false, message: describeDbError(error) };
  }

  revalidatePath(SALARIO_PATH);
  redirect(`${SALARIO_PATH}?ok=salvo`);
}
