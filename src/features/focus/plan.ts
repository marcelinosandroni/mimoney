/**
 * Focus plan — the ADHD-friendly layer over already-computed numbers.
 *
 * Pure module: consumes only what the domain/snapshot/facts already decided
 * (realized totals, bills urgency, classification suggestions, goal target)
 * and answers three questions in order:
 *   1. "how far am I?"  → one progress ratio + plain-language label;
 *   2. "what do I do in the next 2 minutes?" → exactly one next step;
 *   3. "what is already going right?" → short, real micro-wins.
 *
 * It never invents a win or a step: when there is nothing true to celebrate,
 * `wins` is empty and the UI says so; when there is no data, the step is to
 * register/import the first transaction.
 */

import { formatCents, formatCentsRange, formatIsoDateShort } from "@/lib/format/currency";

/** The two-minute promise every step carries (label + tests rely on it). */
export const FOCUS_MINUTES = 2 as const;

export interface FocusBill {
  id: string;
  description: string;
  /** ISO date `YYYY-MM-DD`. */
  dueOn: string;
  /** Negative = overdue, 0 = due today, positive = days ahead. */
  daysUntil: number;
  amountMinCents: number;
  amountMaxCents: number;
}

export interface FocusInput {
  hasData: boolean;
  entriesCents: number;
  exitsCents: number;
  netCents: number;
  /** Monthly savings target in cents, or null when there is no goal basis. */
  targetCents: number | null;
  overdueBills: readonly FocusBill[];
  billsDueToday: readonly FocusBill[];
  nextBill: FocusBill | null;
  uncategorizedCount: number;
  suggestionCount: number;
  openBillsCount: number;
}

export type FocusTone = "positive" | "info" | "warning";

export interface FocusProgress {
  /** Bar fill, clamped 0..1. */
  ratio: number;
  /** Whole percentage actually achieved (0-based; can exceed 100 on a goal). */
  percent: number;
  tone: FocusTone;
  label: string;
  detail: string;
  /** Short right-aligned metric next to the label (e.g. "62%" or "—"). */
  caption: string;
  ariaLabel: string;
}

export type FocusStepKind =
  | "pay-overdue"
  | "pay-today"
  | "categorize"
  | "review"
  | "bill"
  | "import-first"
  | "register";

export interface FocusStep {
  kind: FocusStepKind;
  minutes: typeof FOCUS_MINUTES;
  title: string;
  body: string;
  ctaLabel: string;
  href: string;
  /** Stable test id for the CTA button of this step. */
  focusKey: string;
}

export interface FocusWin {
  id: string;
  label: string;
}

export interface FocusPlan {
  progress: FocusProgress;
  nextStep: FocusStep;
  wins: FocusWin[];
}

const MAX_WINS = 4;

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

function buildProgress(input: FocusInput): FocusProgress {
  const { hasData, entriesCents, exitsCents, netCents, targetCents } = input;

  if (targetCents !== null && targetCents > 0) {
    const raw = netCents / targetCents;
    const ratio = Math.max(0, Math.min(1, raw));
    const percent = Math.max(0, Math.round(raw * 100));
    const goalLabel = `Meta de guardar ${formatCents(targetCents)}`;

    if (netCents >= targetCents) {
      return {
        ratio: 1,
        percent,
        tone: "positive",
        label: `${goalLabel} batida`,
        detail: `Você já guardou ${formatCents(netCents)} — ${percent}% da meta deste mês.`,
        caption: `${percent}%`,
        ariaLabel: `Progresso da meta de guardar: ${percent}% da meta`,
      };
    }
    if (netCents > 0) {
      return {
        ratio,
        percent,
        tone: "info",
        label: goalLabel,
        detail: `Já são ${formatCents(netCents)} guardados — ${percent}%. Faltam ${formatCents(targetCents - netCents)}.`,
        caption: `${percent}%`,
        ariaLabel: `Progresso da meta de guardar: ${percent}% da meta`,
      };
    }
    return {
      ratio: 0,
      percent: 0,
      tone: netCents < 0 ? "warning" : "info",
      label: goalLabel,
      detail:
        netCents < 0
          ? `No período saiu mais do que entrou (${formatCents(netCents)}). O primeiro passo é voltar ao positivo.`
          : `Ainda nada guardado no período. Faltam ${formatCents(targetCents)} para a meta.`,
      caption: "0%",
      ariaLabel: "Progresso da meta de guardar: 0% da meta",
    };
  }

  if (!hasData || entriesCents <= 0) {
    return {
      ratio: 0,
      percent: 0,
      tone: "info",
      label: "Sem entradas no período",
      detail: "Registre ou importe seus lançamentos para acompanhar o progresso.",
      caption: "—",
      ariaLabel: "Progresso: sem entradas no período",
    };
  }

  const raw = netCents / entriesCents;
  const ratio = Math.max(0, Math.min(1, raw));
  const percent = Math.round(raw * 100);

  if (netCents >= 0) {
    return {
      ratio,
      percent,
      tone: raw >= 0.2 ? "positive" : "info",
      label: `Sobrou ${percent}% do que entrou`,
      detail: `De ${formatCents(entriesCents)} que entraram, sobraram ${formatCents(netCents)}.`,
      caption: `${percent}%`,
      ariaLabel: `Progresso: sobrou ${percent}% do que entrou`,
    };
  }

  return {
    ratio: 0,
    percent,
    tone: "warning",
    label: "Gastou mais do que entrou",
    detail: `Entrou ${formatCents(entriesCents)} e saiu ${formatCents(exitsCents)} — faltaram ${formatCents(-netCents)}.`,
    caption: `${percent}%`,
    ariaLabel: `Progresso: saídas superaram entradas em ${Math.abs(percent)}%`,
  };
}

function buildNextStep(input: FocusInput): FocusStep {
  const overdue = [...input.overdueBills].sort((a, b) => a.daysUntil - b.daysUntil)[0];
  if (overdue) {
    const days = Math.abs(overdue.daysUntil);
    return {
      kind: "pay-overdue",
      minutes: FOCUS_MINUTES,
      title: `Pague ${overdue.description}`,
      body: `${formatCentsRange(overdue.amountMinCents, overdue.amountMaxCents)} · vencida há ${days} ${plural(days, "dia", "dias")} (${formatIsoDateShort(overdue.dueOn)}). Abrir a conta e marcar como paga leva 2 minutos.`,
      ctaLabel: "Abrir conta vencida",
      href: "/contas",
      focusKey: `bill-${overdue.id}`,
    };
  }

  const today = input.billsDueToday[0];
  if (today) {
    return {
      kind: "pay-today",
      minutes: FOCUS_MINUTES,
      title: `Pague ${today.description} hoje`,
      body: `${formatCentsRange(today.amountMinCents, today.amountMaxCents)} · vence hoje (${formatIsoDateShort(today.dueOn)}). Adiantar agora tira ela da cabeça pelo resto do dia.`,
      ctaLabel: "Abrir contas",
      href: "/contas",
      focusKey: `bill-${today.id}`,
    };
  }

  if (input.suggestionCount > 0) {
    const count = input.suggestionCount;
    return {
      kind: "categorize",
      minutes: FOCUS_MINUTES,
      title: `Confirme ${count} ${plural(count, "categoria sugerida", "categorias sugeridas")}`,
      body: `${count} ${plural(count, "saída sem categoria que o assistente já sabe onde encaixar", "saídas sem categoria que o assistente já sabe onde encaixar")}. Confirmar leva 2 minutos e deixa seus gráficos certos.`,
      ctaLabel: "Classificar lançamentos",
      href: "/lancamentos",
      focusKey: "suggestions",
    };
  }

  if (input.uncategorizedCount > 0) {
    const count = input.uncategorizedCount;
    return {
      kind: "review",
      minutes: FOCUS_MINUTES,
      title: `Dê categoria a ${count} ${plural(count, "saída", "saídas")}`,
      body: `Sem categoria, elas caem em "Sem categoria" nos gráficos. Uma de cada vez — 2 minutos resolvem as primeiras.`,
      ctaLabel: "Ver lançamentos",
      href: "/lancamentos",
      focusKey: "uncategorized",
    };
  }

  if (!input.hasData) {
    return {
      kind: "import-first",
      minutes: FOCUS_MINUTES,
      title: "Registre seu primeiro lançamento",
      body: "Lance um gasto de hoje ou importe um extrato: em 2 minutos seus gráficos ganham vida.",
      ctaLabel: "Adicionar lançamento",
      href: "/lancamentos",
      focusKey: "first",
    };
  }

  if (input.nextBill) {
    const bill = input.nextBill;
    const when =
      bill.daysUntil <= 0
        ? bill.daysUntil === 0
          ? "vence hoje"
          : `vencida há ${Math.abs(bill.daysUntil)} ${plural(Math.abs(bill.daysUntil), "dia", "dias")}`
        : bill.daysUntil === 1
          ? "vence amanhã"
          : `vence em ${bill.daysUntil} dias`;
    return {
      kind: "bill",
      minutes: FOCUS_MINUTES,
      title: `Confira ${bill.description}`,
      body: `${formatCentsRange(bill.amountMinCents, bill.amountMaxCents)} · ${when} (${formatIsoDateShort(bill.dueOn)}). Deixar o pagamento pronto evita a correria.`,
      ctaLabel: "Abrir contas",
      href: "/contas",
      focusKey: `bill-${bill.id}`,
    };
  }

  return {
    kind: "register",
    minutes: FOCUS_MINUTES,
    title: "Registre o gasto de agora",
    body: "Nenhuma pendência no radar. Anotar uma saída recém-paga mantém seu realizado em dia — leva 2 minutos.",
    ctaLabel: "Novo lançamento",
    href: "/lancamentos",
    focusKey: "register",
  };
}

function buildWins(input: FocusInput): FocusWin[] {
  const wins: FocusWin[] = [];
  const { hasData, entriesCents, exitsCents, netCents, targetCents } = input;

  if (targetCents !== null && targetCents > 0 && netCents >= targetCents) {
    wins.push({ id: "goal", label: "Meta de guardar batida" });
  }
  if (hasData && netCents > 0) {
    wins.push({ id: "net", label: `${formatCents(netCents)} de sobra no período` });
  }
  if (hasData && input.overdueBills.length === 0 && input.openBillsCount > 0) {
    wins.push({ id: "no-overdue", label: "Nenhuma conta vencida" });
  }
  if (hasData && input.uncategorizedCount === 0) {
    wins.push({ id: "categorized", label: "Tudo categorizado" });
  }
  if (hasData && entriesCents > 0 && exitsCents <= entriesCents) {
    wins.push({ id: "under", label: "Gastou menos do que entrou" });
  }

  return wins.slice(0, MAX_WINS);
}

/** Builds the progress bar, the single 2-minute step and the real micro-wins. */
export function buildFocusPlan(input: FocusInput): FocusPlan {
  return {
    progress: buildProgress(input),
    nextStep: buildNextStep(input),
    wins: buildWins(input),
  };
}
