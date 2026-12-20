import type {
  FinancialGoal,
  MaritalStatus,
  NotificationChannel,
} from "@/features/onboarding/domain/profile";
import { type AccountKind, computeBalance } from "@/lib/domain/balance";
import { computeRealized } from "@/lib/domain/realized";

/**
 * Assistant facts — pure projection over the signed-in user's own rows.
 *
 * Every number here comes from the domain layer (`computeBalance`,
 * `computeRealized`) applied to rows already filtered by RLS for the current
 * user. No I/O, no clock: the caller passes `today` (America/Sao_Paulo date).
 */

export const ASSISTANT_PERIOD_DAYS = 30;

export interface AssistantProfileFacts {
  displayName: string | null;
  age: number | null;
  maritalStatus: MaritalStatus | null;
  householdSize: number | null;
  incomeContributors: string | null;
  monthlyIncomeCents: number | null;
  goals: FinancialGoal[];
  notificationPreference: NotificationChannel | null;
}

export interface FactsAccountRow {
  id: string;
  name: string;
  kind: AccountKind;
  usable: boolean;
  outside_balance: boolean;
  opening_cents: number;
}

export interface FactsCategoryRow {
  id: string;
  name: string;
  direction: "in" | "out";
}

export interface FactsTransactionRow {
  id: string;
  occurred_on: string;
  account_id: string;
  direction: "in" | "out";
  amount_cents: number;
  category_id: string | null;
  description: string;
  is_refund: boolean;
  refund_of_id: string | null;
  transfer_id: string | null;
}

export interface FactsBillRow {
  id: string;
  kind: "pagar" | "receber";
  description: string;
  amount_min_cents: number;
  amount_max_cents: number;
  due_on: string | null;
  status: string;
  priority: number;
}

export interface AssistantFactsInput {
  profile: AssistantProfileFacts | null;
  accounts: readonly FactsAccountRow[];
  categories: readonly FactsCategoryRow[];
  transactions: readonly FactsTransactionRow[];
  bills: readonly FactsBillRow[];
  /** `YYYY-MM-DD` (America/Sao_Paulo calendar). */
  today: string;
  periodDays?: number;
}

export interface CategorySpend {
  categoryId: string | null;
  name: string;
  cents: number;
  share: number;
}

export interface UpcomingBillFact {
  id: string;
  description: string;
  dueOn: string;
  amountCents: number;
  daysUntil: number;
  urgency: "vencida" | "hoje" | "semana";
}

export interface ClassificationSuggestion {
  transactionId: string;
  description: string;
  occurredOn: string;
  amountCents: number;
  categoryId: string;
  categoryName: string;
}

export interface AssistantFacts {
  asOf: string;
  period: { from: string; to: string };
  profile: AssistantProfileFacts | null;
  data: {
    accounts: number;
    transactions: number;
    billsOpen: number;
  };
  balance: {
    availableCents: number;
    components: { accountId: string; name: string; balanceCents: number }[];
  };
  flow: {
    entriesCents: number;
    exitsCents: number;
    netCents: number;
    consideredCount: number;
  };
  categories: CategorySpend[];
  topCategory: CategorySpend | null;
  spendingSpike: {
    latestWeekCents: number;
    averageWeekCents: number;
    ratio: number;
  } | null;
  bills: UpcomingBillFact[];
  overdueBillsCount: number;
  uncategorizedCount: number;
  classificationSuggestions: ClassificationSuggestion[];
  goalPlan: {
    monthlyBasisCents: number;
    targetPercent: number;
    targetCents: number;
    goals: FinancialGoal[];
  };
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function assertIsoDate(value: string, label: string): void {
  if (!ISO_DATE_RE.test(value)) {
    throw new RangeError(`${label} must be YYYY-MM-DD, got "${value}"`);
  }
}

function shiftIsoDate(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + days);
  const yy = String(date.getUTCFullYear()).padStart(4, "0");
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function daysBetween(fromIso: string, toIso: string): number {
  const [fy, fm, fd] = fromIso.split("-").map(Number) as [number, number, number];
  const [ty, tm, td] = toIso.split("-").map(Number) as [number, number, number];
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
}

export function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

const CATEGORY_RULES: { keywords: string[]; targets: string[] }[] = [
  {
    keywords: ["supermercado", "mercado", "feira", "hortifruti", "padaria", "acougue"],
    targets: ["mercado", "alimentacao", "comida", "supermercado"],
  },
  {
    keywords: ["restaurante", "lanch", "pizza", "ifood", "bar", "cafe", "delivery"],
    targets: ["alimentacao", "restaurante", "comida", "lazer"],
  },
  {
    keywords: ["farmacia", "drogaria", "remedio", "consulta", "exame", "dentista"],
    targets: ["saude", "farmacia", "medico"],
  },
  {
    keywords: [
      "uber",
      "onibus",
      "taxi",
      "combustivel",
      "gasolina",
      "etanol",
      "metro",
      "estacionamento",
    ],
    targets: ["transporte", "combustivel", "mobilidade"],
  },
  {
    keywords: ["aluguel", "condominio", "luz", "energia", "agua", "internet", "gas"],
    targets: ["moradia", "casa", "contas"],
  },
  {
    keywords: ["netflix", "spotify", "assinatura", "cinema", "streaming", "jogo"],
    targets: ["lazer", "assinatura", "entretenimento"],
  },
  {
    keywords: ["salario", "pagamento", "holerite", "proventos"],
    targets: ["salario", "renda", "receita"],
  },
];

/**
 * Deterministic category suggestion for an uncategorized transaction:
 * keyword rules first, then a direct match against the category names the
 * user actually has. Returns null when nothing fits.
 */
export function suggestCategory(
  description: string,
  categories: readonly FactsCategoryRow[],
): FactsCategoryRow | null {
  const text = normalizeText(description);
  if (text.length === 0 || categories.length === 0) return null;

  for (const rule of CATEGORY_RULES) {
    if (!rule.keywords.some((keyword) => text.includes(keyword))) continue;
    const match = categories.find((category) =>
      rule.targets.some((target) => normalizeText(category.name).includes(target)),
    );
    if (match) return match;
  }

  for (const category of categories) {
    const name = normalizeText(category.name).replace(/_/g, " ");
    if (name.length >= 4 && text.includes(name)) return category;
  }
  return null;
}

const GOAL_SAVINGS_PERCENT: Record<FinancialGoal, number> = {
  save: 20,
  invest: 20,
  pay_debt: 15,
  control_spending: 10,
  other: 10,
};

export function buildAssistantFacts(input: AssistantFactsInput): AssistantFacts {
  assertIsoDate(input.today, "today");
  const periodDays = input.periodDays ?? ASSISTANT_PERIOD_DAYS;
  const from = shiftIsoDate(input.today, -periodDays);
  const to = input.today;

  const balanceResult = computeBalance({
    accounts: input.accounts.map((account) => ({
      id: account.id,
      name: account.name,
      kind: account.kind,
      usable: account.usable,
      outside_balance: account.outside_balance,
      opening_cents: account.opening_cents,
    })),
    transactions: input.transactions,
    asOf: input.today,
  });

  const realized = computeRealized({
    transactions: input.transactions.map((row) => ({
      id: row.id,
      occurred_on: row.occurred_on,
      direction: row.direction,
      amount_cents: row.amount_cents,
      is_refund: row.is_refund,
      refund_of_id: row.refund_of_id,
      transfer_id: row.transfer_id,
    })),
    from,
    to,
  });

  // Which out rows actually counted (annulled purchases and refunds removed).
  const consideredIds = new Set(realized.consideredIds);
  const outCounted = input.transactions.filter(
    (row) =>
      consideredIds.has(row.id) &&
      row.direction === "out" &&
      !row.is_refund &&
      row.transfer_id === null,
  );

  const categoriesById = new Map(input.categories.map((c) => [c.id, c] as const));
  const byCategory = new Map<string, CategorySpend>();
  let uncategorizedCount = 0;
  for (const row of outCounted) {
    const category = row.category_id ? categoriesById.get(row.category_id) : undefined;
    if (!category) uncategorizedCount += 1;
    const key = category?.id ?? "__none__";
    const existing = byCategory.get(key) ?? {
      categoryId: category?.id ?? null,
      name: category?.name ?? "Sem categoria",
      cents: 0,
      share: 0,
    };
    existing.cents += row.amount_cents;
    byCategory.set(key, existing);
  }
  const categorySpends = [...byCategory.values()]
    .map((entry) => ({
      ...entry,
      share: realized.exitsCents > 0 ? entry.cents / realized.exitsCents : 0,
    }))
    .sort((a, b) => b.cents - a.cents);
  const topCategory = categorySpends[0] ?? null;

  // Weekly spending pattern: last 7 days vs the average of the earlier weeks.
  const weeklyBuckets: number[] = [];
  const windowStart = shiftIsoDate(from, 1);
  const lastWeekStart = shiftIsoDate(input.today, -6);
  for (let cursor = windowStart; cursor <= lastWeekStart; ) {
    const bucketEnd = shiftIsoDate(cursor, 6);
    let total = 0;
    for (const row of outCounted) {
      if (row.occurred_on >= cursor && row.occurred_on <= bucketEnd) {
        total += row.amount_cents;
      }
    }
    weeklyBuckets.push(total);
    cursor = shiftIsoDate(cursor, 7);
  }
  let latestWeekCents = 0;
  for (const row of outCounted) {
    if (row.occurred_on >= lastWeekStart && row.occurred_on <= input.today) {
      latestWeekCents += row.amount_cents;
    }
  }
  const priorWeeks = weeklyBuckets.filter(
    (_, index) => index < weeklyBuckets.length - 1 || weeklyBuckets.length <= 1,
  );
  const priorWithoutLast = weeklyBuckets.slice(0, Math.max(0, weeklyBuckets.length - 1));
  const averageWeekCents =
    priorWithoutLast.length > 0
      ? Math.round(
          priorWithoutLast.reduce((sum, value) => sum + value, 0) /
            priorWithoutLast.length,
        )
      : (priorWeeks[0] ?? 0);
  const spendingSpike =
    averageWeekCents > 0 && latestWeekCents > averageWeekCents * 1.5
      ? {
          latestWeekCents,
          averageWeekCents,
          ratio: latestWeekCents / averageWeekCents,
        }
      : null;

  const upcomingBills: UpcomingBillFact[] = input.bills
    .filter((bill) => bill.kind === "pagar" && bill.status === "aberto" && bill.due_on)
    .map((bill) => {
      const dueOn = bill.due_on as string;
      const daysUntil = daysBetween(input.today, dueOn);
      const urgency: UpcomingBillFact["urgency"] =
        daysUntil < 0 ? "vencida" : daysUntil === 0 ? "hoje" : "semana";
      return {
        id: bill.id,
        description: bill.description,
        dueOn,
        amountCents: bill.amount_max_cents,
        daysUntil,
        urgency,
      };
    })
    .filter((bill) => bill.daysUntil <= 7)
    .sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  const overdueBillsCount = upcomingBills.filter(
    (bill) => bill.urgency === "vencida",
  ).length;

  const classificationSuggestions: ClassificationSuggestion[] = [];
  for (const row of outCounted) {
    if (row.category_id) continue;
    if (classificationSuggestions.length >= 5) break;
    const match = suggestCategory(row.description, input.categories);
    if (!match) continue;
    classificationSuggestions.push({
      transactionId: row.id,
      description: row.description,
      occurredOn: row.occurred_on,
      amountCents: row.amount_cents,
      categoryId: match.id,
      categoryName: match.name,
    });
  }

  const profile = input.profile;
  const goals = profile?.goals ?? [];
  const monthlyBasisCents =
    profile?.monthlyIncomeCents && profile.monthlyIncomeCents > 0
      ? profile.monthlyIncomeCents
      : realized.entriesCents;
  const targetPercent =
    goals.length > 0
      ? Math.max(...goals.map((goal) => GOAL_SAVINGS_PERCENT[goal] ?? 10))
      : 10;
  const targetCents = Math.round((monthlyBasisCents * targetPercent) / 100);

  return {
    asOf: input.today,
    period: { from, to },
    profile,
    data: {
      accounts: input.accounts.length,
      transactions: input.transactions.length,
      billsOpen: input.bills.filter((bill) => bill.status === "aberto").length,
    },
    balance: {
      availableCents: balanceResult.availableCents,
      components: balanceResult.components.map((line) => ({
        accountId: line.accountId,
        name: line.name,
        balanceCents: line.balanceCents,
      })),
    },
    flow: {
      entriesCents: realized.entriesCents,
      exitsCents: realized.exitsCents,
      netCents: realized.netCents,
      consideredCount: realized.consideredCount,
    },
    categories: categorySpends,
    topCategory,
    spendingSpike,
    bills: upcomingBills,
    overdueBillsCount,
    uncategorizedCount,
    classificationSuggestions,
    goalPlan: {
      monthlyBasisCents,
      targetPercent,
      targetCents,
      goals,
    },
  };
}

export interface AssistantInsight {
  id: string;
  tone: "info" | "positive" | "warning";
  title: string;
  body: string;
}
