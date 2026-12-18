/**
 * Scenario selection shared by the server view builder and the client toggles.
 * Pure and framework-free: only describes WHICH scenarios are active. Every
 * amount and every total is computed by `lib/domain/forecast.ts` — never here.
 */

export const ARROZ_CHOICES = ["none", "60", "100"] as const;
export type ArrozChoice = (typeof ARROZ_CHOICES)[number];

export interface PrevisaoSelection {
  /** "none" = golden (no arroz/flocão); "60" / "100" = missing arroz scenario. */
  arroz: ArrozChoice;
  /** Adds the overdue R$ 1.600 lawyer bill — outside the golden number (§3.15). */
  advogado: boolean;
}

export const BASE_SELECTION: PrevisaoSelection = { arroz: "none", advogado: false };

/** All combinations the page precomputes on the server through the domain. */
export const PREVISAO_COMBINATIONS: readonly PrevisaoSelection[] = [
  { arroz: "none", advogado: false },
  { arroz: "60", advogado: false },
  { arroz: "100", advogado: false },
  { arroz: "none", advogado: true },
  { arroz: "60", advogado: true },
  { arroz: "100", advogado: true },
];

export function selectionKey(selection: PrevisaoSelection): string {
  return `arroz-${selection.arroz}${selection.advogado ? "-advogado" : ""}`;
}

/** Toggle labels (pt-BR) — presentation only, amounts come from the domain scenario. */
export const ARROZ_OPTIONS: readonly { value: ArrozChoice; label: string }[] = [
  { value: "none", label: "Sem faltar" },
  { value: "60", label: "Faltar arroz −R$ 60" },
  { value: "100", label: "Faltar arroz −R$ 100" },
];
