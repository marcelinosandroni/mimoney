/**
 * Pure parsing for `/salario` — the payroll form (FormData → `PayrollInput`).
 *
 * Kept framework-free so the page, the Server Action and the unit tests share
 * the exact same validation rules. Money crosses the form boundary as pt-BR
 * text and becomes integer cents before `computePayroll` sees it.
 */

import type { IrrfMode } from "@/lib/domain/payroll";
import { parseBrlToCents, parseNonNegativeBrlToCents } from "./money";

/** Defaults from the 31/12 payslip (plan §3 regra 10): net R$ 2.422,93. */
export const PAYROLL_DEFAULTS = {
  gross: "9.500,00",
  vale: "3.800,00",
  dependents: "2",
  health: "940,00",
  dental: "21,21",
  irrfMode: "dependent",
} as const;

export const IRRF_MODE_OPTIONS: readonly { value: IrrfMode; label: string }[] = [
  { value: "dependent", label: "Dependentes (padrão do holerite)" },
  { value: "simplified", label: "Desconto simplificado (R$ 607,20)" },
  { value: "auto", label: "Automático (menor IRRF)" },
];

const IRRF_MODES: readonly IrrfMode[] = ["dependent", "simplified", "auto"];

export interface PayrollFormData {
  /** First day of the competence month (`YYYY-MM-01`). */
  competence: string;
  grossCents: number;
  valeCents: number;
  dependents: number;
  healthCents: number;
  dentalCents: number;
  irrfMode: IrrfMode;
}

export type ParsePayrollFormResult =
  | { success: true; data: PayrollFormData }
  | { success: false; message: string; fieldErrors: Record<string, string> };

export interface PayrollActionState {
  ok: boolean;
  message?: string;
  fieldErrors?: Record<string, string>;
}

export const INITIAL_PAYROLL_ACTION_STATE: PayrollActionState = { ok: false };

function readField(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

/**
 * Normalizes `<input type="month">` ("2026-12") or "2026-12-01" into the
 * first day of that month (the `payroll_runs_competence_first_day` check).
 * Returns `null` for anything else.
 */
export function normalizeCompetence(raw: string): string | null {
  const trimmed = raw.trim();
  const match = /^(\d{4})-(0[1-9]|1[0-2])(?:-01)?$/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return null;
  return `${match[1]}-${match[2]}-01`;
}

/**
 * Converts the pt-BR payroll form into validated domain input.
 *
 * Bruto must be positive; vale, saúde e dental accept zero/blank (default 0);
 * dependentes is an integer 0..20 (the domain's own bound).
 */
export function parsePayrollForm(formData: FormData): ParsePayrollFormResult {
  const fieldErrors: Record<string, string> = {};

  const competence = normalizeCompetence(readField(formData, "competence"));
  if (competence === null) {
    fieldErrors.competence = "Informe uma competência válida (mês/ano).";
  }

  const grossCents = parseBrlToCents(readField(formData, "gross"));
  if (grossCents === null) {
    fieldErrors.gross = "Informe o salário bruto (ex.: 9.500,00).";
  }

  const valeRaw = readField(formData, "vale").trim();
  const valeCents = valeRaw === "" ? 0 : parseNonNegativeBrlToCents(valeRaw);
  if (valeCents === null) {
    fieldErrors.vale = "Vale inválido. Use, por exemplo, 3.800,00.";
  }

  const dependentsRaw = readField(formData, "dependents").trim();
  const dependents = dependentsRaw === "" ? 0 : Number(dependentsRaw);
  if (!/^\d+$/.test(dependentsRaw === "" ? "0" : dependentsRaw) || dependents > 20) {
    fieldErrors.dependents = "Dependentes: um inteiro entre 0 e 20.";
  }

  const healthRaw = readField(formData, "health").trim();
  const healthCents = healthRaw === "" ? 0 : parseNonNegativeBrlToCents(healthRaw);
  if (healthCents === null) {
    fieldErrors.health = "Saúde inválida. Use, por exemplo, 940,00.";
  }

  const dentalRaw = readField(formData, "dental").trim();
  const dentalCents = dentalRaw === "" ? 0 : parseNonNegativeBrlToCents(dentalRaw);
  if (dentalCents === null) {
    fieldErrors.dental = "Dental inválido. Use, por exemplo, 21,21.";
  }

  const irrfRaw = readField(formData, "irrfMode").trim();
  const irrfMode: IrrfMode =
    irrfRaw === ""
      ? "dependent"
      : (IRRF_MODES as readonly string[]).includes(irrfRaw)
        ? (irrfRaw as IrrfMode)
        : "dependent";
  if (irrfRaw !== "" && !(IRRF_MODES as readonly string[]).includes(irrfRaw)) {
    fieldErrors.irrfMode = "Modo de IRRF inválido.";
  }

  if (
    Object.keys(fieldErrors).length > 0 ||
    competence === null ||
    grossCents === null ||
    valeCents === null ||
    healthCents === null ||
    dentalCents === null
  ) {
    return { success: false, message: "Revise os campos destacados.", fieldErrors };
  }

  if (valeCents > grossCents) {
    return {
      success: false,
      message: "O vale não pode ser maior que o salário bruto.",
      fieldErrors: { vale: "O vale não pode exceder o bruto." },
    };
  }

  return {
    success: true,
    data: {
      competence,
      grossCents,
      valeCents,
      dependents,
      healthCents,
      dentalCents,
      irrfMode,
    },
  };
}
