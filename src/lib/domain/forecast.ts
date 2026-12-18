/**
 * Forecast domain (TASK-1.9) — cash projection up to a horizon (31/12).
 *
 * Pure module: no I/O, no framework imports, no real clock. All money is integer
 * cents (`number` holding safe integers); floats are rejected, never rounded.
 *
 * Composes the other domain modules instead of duplicating their rules:
 *   - `balance.ts`  → starting "dinheiro hoje" (`availableCents` as of `asOfDate`);
 *   - `bills.ts`    → `Bill` records (parser + status normalization, rule §3.14);
 *   - `payroll.ts`  → caller passes `computePayroll(...).netCents` as the salary.
 *
 * Business rules (plan §3):
 *   - §3.3/§3.4/§3.5 — cards are NOT cash. VA (5011, R$ 2.000) and POD (7059,
 *     R$ 2.000) loads land on 31/12 in their OWN bucket (`cartoes.va`,
 *     `cartoes.pod`); they never enter the cash lines or `dinheiroFinalCents`.
 *     The POD's current R$ 26,81 stays outside (it is not in `availableCents`
 *     either, because `computeBalance` keeps cards out).
 *   - §3.6 — VR (0012) is never loaded: no VR key exists in the result.
 *   - §3.15 — the overdue lawyer bill (`advogado-1600`, R$ 1.600) is NOT deducted
 *     from the golden forecast. It can be toggled through a scenario.
 *   - §3.14 — bills already paid in the extract must arrive reconciled
 *     (`status: "pago"`, `paidTransactionId` set) from the import; this module
 *     only counts `kind: "pagar"` + `status: "aberto"` bills.
 *
 * Base bill selection (cash outflows):
 *   - only `kind === "pagar"` and `status === "aberto"` (paid/retido/condicional/
 *     calote/receber are out; receivables other than the salary are not modelled
 *     here to avoid double counting the `salario-31` bill with payroll);
 *   - bills referenced by any scenario (`addBills`) are opt-in and NEVER counted
 *     in the base forecast (e.g. `comida-base` arroz/flocão only enters through
 *     the "se faltar arroz" scenario);
 *   - bills due inside the window `(asOfDate, horizonDate]`;
 *   - undated bills (`dueOn === null`) only when `priority === 1` (the owner's
 *     essential food commitments, e.g. `comida-gado`), placed on `horizonDate`;
 *   - overdue bills (`dueOn <= asOfDate`) are excluded (e.g. `advogado-1600`);
 *   - amount used is `amountMaxCents` (conservative worst case for a range).
 */

import { type BalanceAccount, type BalanceTransaction, computeBalance } from "./balance";
import type { Bill } from "./schemas";

/** Card load on 31/12 (rule §3.4/§3.5): VA R$ 2.000, POD R$ 2.000. */
export const CARD_LOAD_VA_CENTS = 200_000;
export const CARD_LOAD_POD_CENTS = 200_000;

export interface ForecastBalanceSource {
  accounts: readonly BalanceAccount[];
  transactions: readonly BalanceTransaction[];
}

export interface ForecastSalary {
  /** Payment date `YYYY-MM-DD`; only counted when inside `(asOfDate, horizonDate]`. */
  date: string;
  /** `computePayroll(...).netCents` — payroll logic lives in `payroll.ts`. */
  netCents: number;
  label?: string;
}

export interface ForecastCardLoads {
  vaCents?: number;
  podCents?: number;
  date?: string;
}

export interface ForecastScenarioBill {
  /** Id of a `Bill` present in `input.bills`. */
  billId: string;
  /** Overrides the bill amount (e.g. comida-base 60 vs 100). Defaults to `amountMaxCents`. */
  amountCents?: number;
}

export interface ForecastScenario {
  id: string;
  label: string;
  /** Extra bills toggled on by this scenario; they are excluded from the base. */
  addBills?: readonly ForecastScenarioBill[];
  /** Signed extra cash delta in cents beyond `addBills` (negative = outflow). */
  deltaCents?: number;
}

export interface ForecastInput {
  asOfDate: string;
  /** Defaults to `YYYY-12-31` of the `asOfDate` year. */
  horizonDate?: string;
  balance: ForecastBalanceSource;
  bills: readonly Bill[];
  salary?: ForecastSalary;
  cardLoads?: ForecastCardLoads;
  scenarios?: readonly ForecastScenario[];
}

export interface ForecastItem {
  kind: "bill" | "salary";
  id: string;
  label: string;
  direction: "in" | "out";
  amountCents: number;
}

export interface ForecastLine {
  date: string;
  saldoAnteriorCents: number;
  entradasCents: number;
  saidasCents: number;
  saldoCents: number;
  itens: ForecastItem[];
}

export interface ForecastScenarioResult {
  id: string;
  label: string;
  dinheiroFinalCents: number;
  cartoes: { va: number; pod: number };
  totalCents: number;
  /** Difference vs. the base `dinheiroFinalCents` (negative = extra outflow). */
  deltaCents: number;
}

export interface ForecastResult {
  asOfDate: string;
  horizonDate: string;
  disponivelHojeCents: number;
  dinheiroFinalCents: number;
  cartoes: { va: number; pod: number };
  totalCents: number;
  linhas: ForecastLine[];
  cenarios: ForecastScenarioResult[];
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseIsoDate(value: string, label: string): Date {
  if (!ISO_DATE_RE.test(value)) {
    throw new RangeError(`${label} must be an ISO date YYYY-MM-DD, got "${value}"`);
  }
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (
    probe.getUTCFullYear() !== y ||
    probe.getUTCMonth() !== m - 1 ||
    probe.getUTCDate() !== d
  ) {
    throw new RangeError(`${label} is not a valid calendar date: "${value}"`);
  }
  return probe;
}

function formatIsoDate(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, "0");
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function assertCents(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative integer amount in cents`);
  }
}

function assertSignedCents(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be an integer amount in cents, got ${value}`);
  }
}

function assertSafeTotal(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} overflowed safe integer cents: ${value}`);
  }
}

/**
 * Projects the cash balance day by day from `asOfDate` to `horizonDate` and
 * reports card loads separately. Does not mutate its input.
 */
export function computeForecast(input: ForecastInput): ForecastResult {
  const { asOfDate, bills, salary, cardLoads, scenarios = [] } = input;
  const asOf = parseIsoDate(asOfDate, "asOfDate");
  const horizonDate = input.horizonDate ?? `${asOfDate.slice(0, 4)}-12-31`;
  const horizon = parseIsoDate(horizonDate, "horizonDate");
  if (horizon.getTime() < asOf.getTime()) {
    throw new RangeError(`horizonDate ${horizonDate} is before asOfDate ${asOfDate}`);
  }

  // Starting cash comes from the balance domain (cards excluded by design).
  const balance = computeBalance({
    accounts: input.balance.accounts,
    transactions: input.balance.transactions,
    asOf: asOfDate,
  });
  const disponivelHojeCents = balance.availableCents;
  assertSafeTotal(disponivelHojeCents, "available balance");

  // Scenario-only bills are opt-in: never counted in the base forecast.
  const scenarioBillIds = new Set<string>();
  for (const scenario of scenarios) {
    if (scenario.id.trim().length === 0) {
      throw new RangeError("scenario id must not be blank");
    }
    for (const entry of scenario.addBills ?? []) {
      scenarioBillIds.add(entry.billId);
      if (entry.amountCents !== undefined) {
        assertCents(entry.amountCents, `scenario ${scenario.id} bill ${entry.billId}`);
      }
    }
    if (scenario.deltaCents !== undefined) {
      assertSignedCents(scenario.deltaCents, `scenario ${scenario.id} deltaCents`);
    }
  }

  const itemsByDate = new Map<string, ForecastItem[]>();
  const pushItem = (date: string, item: ForecastItem) => {
    const bucket = itemsByDate.get(date);
    if (bucket) bucket.push(item);
    else itemsByDate.set(date, [item]);
  };

  for (const bill of bills) {
    if (bill.kind !== "pagar" || bill.status !== "aberto") continue;
    if (scenarioBillIds.has(bill.id)) continue;
    assertCents(bill.amountMaxCents, `bill ${bill.id} amountMaxCents`);

    let date: string;
    if (bill.dueOn === null) {
      if (bill.priority !== 1) continue;
      // Undated essential commitment: allocated to the horizon date.
      date = horizonDate;
    } else {
      parseIsoDate(bill.dueOn, `bill ${bill.id} dueOn`);
      if (bill.dueOn <= asOfDate || bill.dueOn > horizonDate) continue;
      date = bill.dueOn;
    }
    if (bill.amountMaxCents === 0) continue;
    pushItem(date, {
      kind: "bill",
      id: bill.id,
      label: bill.description,
      direction: "out",
      amountCents: bill.amountMaxCents,
    });
  }

  if (salary) {
    assertCents(salary.netCents, "salary netCents");
    parseIsoDate(salary.date, "salary date");
    if (salary.date > asOfDate && salary.date <= horizonDate && salary.netCents > 0) {
      pushItem(salary.date, {
        kind: "salary",
        id: "salary",
        label: salary.label ?? "Salário líquido",
        direction: "in",
        amountCents: salary.netCents,
      });
    }
  }

  // Daily cash lines: every calendar day in (asOfDate, horizonDate].
  const linhas: ForecastLine[] = [];
  let running = disponivelHojeCents;
  const cursor = new Date(asOf.getTime());
  cursor.setUTCDate(cursor.getUTCDate() + 1);
  while (cursor.getTime() <= horizon.getTime()) {
    const date = formatIsoDate(cursor);
    const itens = itemsByDate.get(date) ?? [];
    let entradasCents = 0;
    let saidasCents = 0;
    for (const item of itens) {
      if (item.direction === "in") entradasCents += item.amountCents;
      else saidasCents += item.amountCents;
    }
    const saldoAnteriorCents = running;
    running = saldoAnteriorCents + entradasCents - saidasCents;
    assertSafeTotal(running, `cash balance on ${date}`);
    linhas.push({
      date,
      saldoAnteriorCents,
      entradasCents,
      saidasCents,
      saldoCents: running,
      itens,
    });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  const dinheiroFinalCents = running;

  // Cards live in their own bucket; VR never receives a load (§3.6).
  const va = cardLoads?.vaCents ?? CARD_LOAD_VA_CENTS;
  const pod = cardLoads?.podCents ?? CARD_LOAD_POD_CENTS;
  assertCents(va, "cardLoads.vaCents");
  assertCents(pod, "cardLoads.podCents");
  if (cardLoads?.date !== undefined) parseIsoDate(cardLoads.date, "cardLoads.date");
  const cartoes = { va, pod };
  const totalCents = dinheiroFinalCents + va + pod;
  assertSafeTotal(totalCents, "forecast total");

  // Scenario toggles: base cash plus opt-in bills and signed deltas.
  const cenarios: ForecastScenarioResult[] = scenarios.map((scenario) => {
    let scenarioOutCents = 0;
    for (const entry of scenario.addBills ?? []) {
      const bill = bills.find((candidate) => candidate.id === entry.billId);
      if (!bill) {
        throw new RangeError(
          `scenario ${scenario.id} references unknown bill "${entry.billId}"`,
        );
      }
      const amountCents = entry.amountCents ?? bill.amountMaxCents;
      assertCents(amountCents, `scenario ${scenario.id} bill ${bill.id}`);
      scenarioOutCents += amountCents;
    }
    const dinheiroFinalCentsScenario =
      dinheiroFinalCents - scenarioOutCents + (scenario.deltaCents ?? 0);
    assertSafeTotal(dinheiroFinalCentsScenario, `scenario ${scenario.id} cash`);
    const scenarioTotalCents = dinheiroFinalCentsScenario + va + pod;
    assertSafeTotal(scenarioTotalCents, `scenario ${scenario.id} total`);
    return {
      id: scenario.id,
      label: scenario.label,
      dinheiroFinalCents: dinheiroFinalCentsScenario,
      cartoes: { va, pod },
      totalCents: scenarioTotalCents,
      deltaCents: dinheiroFinalCentsScenario - dinheiroFinalCents,
    };
  });

  return {
    asOfDate,
    horizonDate,
    disponivelHojeCents,
    dinheiroFinalCents,
    cartoes,
    totalCents,
    linhas,
    cenarios,
  };
}
