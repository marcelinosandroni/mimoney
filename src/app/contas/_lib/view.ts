import type { Bill, BillKind, BillRecurrence, BillStatus } from "@/lib/domain/schemas";
import { formatCents, formatCentsRange, formatIsoDate } from "@/lib/format/currency";

/**
 * View-model for `/contas` (TASK-6.1) — pure projection over the `bills` rows.
 *
 * Grouping/sorting is presentation only: every rule that decides *which* value
 * counts for saldo/KPIs lives in `src/lib/domain/*` (the dashboard snapshot and
 * forecast never read this module). The outside-cash panel mirrors plan §3.8
 * and is deliberately isolated: nothing here is summed into saldo or KPIs.
 */

export type SearchParamValue = string | string[] | undefined;
export type SearchParamsRecord = Record<string, SearchParamValue>;

export const BILL_STATUS_ORDER = [
  "aberto",
  "a_renegociar",
  "retido",
  "condicional",
  "recebido",
  "pago",
  "zerado",
] as const satisfies readonly BillStatus[];

export interface StatusMeta {
  label: string;
  hint: string;
}

export const STATUS_META: Record<BillStatus, StatusMeta> = {
  aberto: { label: "Aberto", hint: "Em aberto — entra no planejamento do mês." },
  a_renegociar: {
    label: "A renegociar",
    hint: "Calote assumido / dívida a renegociar — fora do caixa.",
  },
  retido: { label: "Retido", hint: "Bloqueado ou retido — fora do caixa." },
  condicional: {
    label: "Condicional",
    hint: "Depende de terceiro (carro em garantia) — fora do caixa.",
  },
  recebido: { label: "Recebido", hint: "Já recebido." },
  pago: { label: "Pago", hint: "Pago ou descontado em folha." },
  zerado: { label: "Zerado", hint: "Saldo zerado." },
};

export const OUTSIDE_CASH_STATUSES: readonly BillStatus[] = [
  "a_renegociar",
  "retido",
  "condicional",
];

export function isOutsideCashStatus(status: BillStatus): boolean {
  return OUTSIDE_CASH_STATUSES.includes(status);
}

const PRIORITY_LABELS: Record<number, string> = {
  1: "P1 · máxima",
  2: "P2 · média",
  3: "P3 · baixa",
};

export function priorityLabel(priority: number): string {
  return PRIORITY_LABELS[priority] ?? `P${priority}`;
}

export function kindLabel(kind: BillKind): string {
  return kind === "pagar" ? "Pagar" : "Receber";
}

export function statusLabel(status: BillStatus): string {
  return STATUS_META[status].label;
}

export function recurrenceLabel(recurrence: BillRecurrence): string {
  return recurrence === "monthly" ? "Mensal" : "Avulsa";
}

// ------------------------------------------------------------------- filters

export interface ContasFilters {
  status?: BillStatus;
}

function firstValue(value: SearchParamValue): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

/** Normalizes Next 16 `searchParams`; unknown statuses fall back to "todos". */
export function parseContasFilters(params: SearchParamsRecord): ContasFilters {
  const raw = firstValue(params.status)?.trim();
  const status = BILL_STATUS_ORDER.find((candidate) => candidate === raw);
  return status ? { status } : {};
}

// ------------------------------------------------------------------ grouping

/** Priority 1 first, then soonest due date (no date last), then description. */
export function compareBills(a: Bill, b: Bill): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  if (a.dueOn !== b.dueOn) {
    if (a.dueOn === null) return 1;
    if (b.dueOn === null) return -1;
    return a.dueOn.localeCompare(b.dueOn);
  }
  const byDescription = a.description.localeCompare(b.description, "pt-BR");
  if (byDescription !== 0) return byDescription;
  return a.id.localeCompare(b.id);
}

function sumCents(bills: readonly Bill[], pick: (bill: Bill) => number): number {
  return bills.reduce((total, bill) => total + pick(bill), 0);
}

export interface ContaStatusGroup {
  status: BillStatus;
  label: string;
  hint: string;
  bills: Bill[];
  count: number;
  minCents: number;
  maxCents: number;
  /** True for retido/condicional/a_renegociar (painel fora do caixa). */
  outsideCash: boolean;
}

export interface ContasView {
  total: number;
  visible: number;
  filter: ContasFilters;
  groups: ContaStatusGroup[];
  statusCounts: Record<BillStatus, number>;
}

export function buildContasView(
  bills: readonly Bill[],
  filter: ContasFilters = {},
): ContasView {
  const statusCounts = {} as Record<BillStatus, number>;
  for (const status of BILL_STATUS_ORDER) statusCounts[status] = 0;
  for (const bill of bills) statusCounts[bill.status] += 1;

  const groups: ContaStatusGroup[] = [];
  for (const status of BILL_STATUS_ORDER) {
    if (filter.status !== undefined && filter.status !== status) continue;
    const items = bills.filter((bill) => bill.status === status).sort(compareBills);
    if (items.length === 0) continue;
    groups.push({
      status,
      label: STATUS_META[status].label,
      hint: STATUS_META[status].hint,
      bills: items,
      count: items.length,
      minCents: sumCents(items, (bill) => bill.amountMinCents),
      maxCents: sumCents(items, (bill) => bill.amountMaxCents),
      outsideCash: isOutsideCashStatus(status),
    });
  }

  const visible =
    filter.status === undefined ? bills.length : statusCounts[filter.status];
  return { total: bills.length, visible, filter, groups, statusCounts };
}

// ------------------------------------------------------------- outside cash

export type OutsideCashGroupKey = "bloqueados" | "calotes" | "condicional" | "recebivel";
export type OutsideCashSource = "bills" | "plano";

export interface OutsideCashItem {
  key: string;
  label: string;
  detail: string;
  amountMinCents: number;
  amountMaxCents: number;
  source: OutsideCashSource;
  billId?: string;
  billStatus?: BillStatus;
  billDueOn?: string | null;
}

export interface OutsideCashGroup {
  key: OutsideCashGroupKey;
  label: string;
  hint: string;
  items: OutsideCashItem[];
  minCents: number;
  maxCents: number;
  hasStaticItems: boolean;
}

export interface OutsideCashPanel {
  groups: OutsideCashGroup[];
  minCents: number;
  maxCents: number;
  /** Some item has no matching bill and comes from plan §3.8. */
  hasStaticItems: boolean;
  /** At least one item is backed by a bill row in the database. */
  hasBillItems: boolean;
}

/**
 * Known plan §3.8 values, used when the backing bill is absent. There is no
 * dedicated outside-cash table yet, so this panel is informational until its
 * own modeling lands.
 */
export const OUTSIDE_CASH_PLAN = {
  acordoRetidoCents: 1_100_000,
  acordoLiquidoCents: 850_000,
  contasRetidasCents: 650_000,
  calotesCents: 1_450_000,
  condicionalCents: 930_000,
  recebivelLeandroMinCents: 270_000,
  recebivelLeandroMaxCents: 324_000,
} as const;

function billRef(
  bill: Bill,
): Pick<OutsideCashItem, "billId" | "billStatus" | "billDueOn"> {
  return { billId: bill.id, billStatus: bill.status, billDueOn: bill.dueOn };
}

function buildOutsideGroup(
  key: OutsideCashGroupKey,
  label: string,
  hint: string,
  items: OutsideCashItem[],
): OutsideCashGroup {
  return {
    key,
    label,
    hint,
    items,
    minCents: items.reduce((total, item) => total + item.amountMinCents, 0),
    maxCents: items.reduce((total, item) => total + item.amountMaxCents, 0),
    hasStaticItems: items.some((item) => item.source === "plano"),
  };
}

/**
 * Compromissos fora do caixa (§3.8): bloqueados/retidos, calotes assumidos,
 * condicional do carro em garantia e recebível do Leandro. Uses bills when
 * present (status `retido`/`condicional`/`a_renegociar` and `carro-atrasado`)
 * and falls back to the plan's known items when a bill is missing.
 */
export function buildOutsideCashPanel(bills: readonly Bill[]): OutsideCashPanel {
  const byId = new Map(bills.map((bill) => [bill.id, bill]));
  const consumed = new Set<string>();

  // 1. Bloqueados / retidos: acordo 11.000 (8.500 seu + 2.500 advogada) + contas 6.500.
  const bloqueados: OutsideCashItem[] = [];
  const acordoBill = byId.get("acordo-trabalhista");
  if (acordoBill) consumed.add(acordoBill.id);
  const advogadaCents =
    OUTSIDE_CASH_PLAN.acordoRetidoCents - OUTSIDE_CASH_PLAN.acordoLiquidoCents;
  bloqueados.push({
    key: "acordo-trabalhista",
    label: "Acordo trabalhista retido",
    detail: acordoBill
      ? `Bloqueio total de ${formatCents(OUTSIDE_CASH_PLAN.acordoRetidoCents)} (${formatCents(OUTSIDE_CASH_PLAN.acordoLiquidoCents)} seus + ${formatCents(advogadaCents)} da advogada); bill acordo-trabalhista em status retido.`
      : `Bloqueado pelo juiz: ${formatCents(OUTSIDE_CASH_PLAN.acordoRetidoCents)} (${formatCents(OUTSIDE_CASH_PLAN.acordoLiquidoCents)} seus + ${formatCents(advogadaCents)} da advogada).`,
    amountMinCents: OUTSIDE_CASH_PLAN.acordoRetidoCents,
    amountMaxCents: OUTSIDE_CASH_PLAN.acordoRetidoCents,
    source: "plano",
    ...(acordoBill ? billRef(acordoBill) : {}),
  });

  const contasBill = byId.get("retido-judicial-contas");
  if (contasBill) consumed.add(contasBill.id);
  bloqueados.push({
    key: "retido-judicial-contas",
    label: "Valor retido das contas (judicial)",
    detail: contasBill
      ? "Valor retido das contas pelo processo familiar com o pai; bill retido-judicial-contas."
      : "Retido das contas pelo processo familiar com o pai (plano §3.8).",
    amountMinCents: contasBill?.amountMinCents ?? OUTSIDE_CASH_PLAN.contasRetidasCents,
    amountMaxCents: contasBill?.amountMaxCents ?? OUTSIDE_CASH_PLAN.contasRetidasCents,
    source: contasBill ? "bills" : "plano",
    ...(contasBill ? billRef(contasBill) : {}),
  });

  for (const bill of bills) {
    if (bill.status !== "retido" || consumed.has(bill.id)) continue;
    consumed.add(bill.id);
    bloqueados.push({
      key: bill.id,
      label: bill.description,
      detail: `Bill ${bill.id} em status retido — fora do caixa.`,
      amountMinCents: bill.amountMinCents,
      amountMaxCents: bill.amountMaxCents,
      source: "bills",
      ...billRef(bill),
    });
  }

  // 2. Calotes assumidos: bills em a_renegociar, ou o total do plano.
  const caloteBills = bills
    .filter((bill) => bill.status === "a_renegociar")
    .sort(compareBills);
  for (const bill of caloteBills) consumed.add(bill.id);
  const calotes: OutsideCashItem[] =
    caloteBills.length > 0
      ? caloteBills.map((bill) => ({
          key: bill.id,
          label: bill.description,
          detail: `Bill ${bill.id} em status a renegociar — calote assumido, fora do caixa.`,
          amountMinCents: bill.amountMinCents,
          amountMaxCents: bill.amountMaxCents,
          source: "bills" as const,
          ...billRef(bill),
        }))
      : [
          {
            key: "calotes-plano",
            label: "Calotes assumidos (aluguel, caução e energia)",
            detail: "Calote assumido em 11/12; valores do plano §3.8.",
            amountMinCents: OUTSIDE_CASH_PLAN.calotesCents,
            amountMaxCents: OUTSIDE_CASH_PLAN.calotesCents,
            source: "plano" as const,
          },
        ];
  const calotesHint =
    caloteBills.length > 0
      ? "Calotes assumidos — aluguel, caução e energia; bills na faixa abaixo (regra §3.8 referencia R$ 14.500,00)."
      : "Calotes assumidos (aluguel, caução e energia) — valor conhecido do plano §3.8.";

  // 3. Condicional: carro em garantia (só paga se o Leandro pagar a atrasada).
  const condicionais = bills
    .filter((bill) => bill.status === "condicional")
    .sort(compareBills);
  for (const bill of condicionais) consumed.add(bill.id);
  const condicionalItems: OutsideCashItem[] =
    condicionais.length > 0
      ? condicionais.map((bill) => ({
          key: bill.id,
          label: bill.description,
          detail: `Bill ${bill.id} em status condicional — só é pago se o Leandro pagar a parcela atrasada.`,
          amountMinCents: bill.amountMinCents,
          amountMaxCents: bill.amountMaxCents,
          source: "bills" as const,
          ...billRef(bill),
        }))
      : [
          {
            key: "condicional-plano",
            label: "Empréstimo carro em garantia (condicional ao Leandro)",
            detail:
              "Parcela condicional ao Leandro pagar a atrasada; valor do plano §3.8.",
            amountMinCents: OUTSIDE_CASH_PLAN.condicionalCents,
            amountMaxCents: OUTSIDE_CASH_PLAN.condicionalCents,
            source: "plano" as const,
          },
        ];

  // 4. Recebível Leandro: parcela do carro vencida (carro-atrasado, R$ 2.700–3.240).
  const leandroBill =
    bills.find((bill) => bill.id === "carro-atrasado") ??
    bills.find(
      (bill) =>
        bill.kind === "receber" &&
        /leandro/i.test(bill.description) &&
        bill.status !== "recebido" &&
        bill.status !== "pago" &&
        bill.status !== "zerado",
    );
  const recebivel: OutsideCashItem[] = leandroBill
    ? [
        {
          key: leandroBill.id,
          label: leandroBill.description,
          detail: `Bill ${leandroBill.id} em status ${statusLabel(leandroBill.status)} — parcela do carro vencida do comprador Leandro; fora do caixa.`,
          amountMinCents: leandroBill.amountMinCents,
          amountMaxCents: leandroBill.amountMaxCents,
          source: "bills",
          ...billRef(leandroBill),
        },
      ]
    : [
        {
          key: "recebivel-leandro-plano",
          label: "Parcela carro — dezembro (comprador Leandro)",
          detail:
            "Parcela vencida em 05/12 (R$ 2.700,00 + 20% de multa = R$ 3.240,00) — valor do plano §3.8.",
          amountMinCents: OUTSIDE_CASH_PLAN.recebivelLeandroMinCents,
          amountMaxCents: OUTSIDE_CASH_PLAN.recebivelLeandroMaxCents,
          source: "plano",
        },
      ];

  const groups: OutsideCashGroup[] = [
    buildOutsideGroup(
      "bloqueados",
      "Bloqueados / retidos",
      "Acordo trabalhista retido + valor retido das contas (regra §3.8).",
      bloqueados,
    ),
    buildOutsideGroup("calotes", "Calotes assumidos", calotesHint, calotes),
    buildOutsideGroup(
      "condicional",
      "Condicional — carro em garantia",
      "Empréstimo do carro em garantia: só é pago se o Leandro quitar a parcela atrasada.",
      condicionalItems,
    ),
    buildOutsideGroup(
      "recebivel",
      "Recebível Leandro",
      "Parcela do carro vendido ao Leandro — ainda não recebida; fora do caixa.",
      recebivel,
    ),
  ];

  return {
    groups,
    minCents: groups.reduce((total, group) => total + group.minCents, 0),
    maxCents: groups.reduce((total, group) => total + group.maxCents, 0),
    hasStaticItems: groups.some((group) => group.hasStaticItems),
    hasBillItems: groups.some((group) =>
      group.items.some((item) => item.source === "bills"),
    ),
  };
}

/** Detail line for a list row: due date fallback label. */
export function dueLabel(dueOn: string | null): string {
  return dueOn === null ? "sem vencimento" : `vence ${formatIsoDate(dueOn)}`;
}

/** Re-exported for convenience in tests/components. */
export { formatCentsRange };
