/**
 * Dashboard → focus plan adapter. Pure mapping: the snapshot already carries
 * realized totals and bill urgency; the assistant overview (when present)
 * supplies the goal target, classification suggestions and open bills count.
 * No rules live here — `buildFocusPlan` decides everything.
 */

import { buildFocusPlan, type FocusBill, type FocusPlan } from "@/features/focus/plan";
import type { DashboardSnapshot, UpcomingBill } from "./snapshot";

export interface DashboardAssistantFocus {
  /** Monthly savings target in cents, or null when the user has no profile. */
  targetCents: number | null;
  uncategorizedCount: number;
  suggestionCount: number;
  openBillsCount: number;
}

function toFocusBill(bill: UpcomingBill): FocusBill {
  return {
    id: bill.id,
    description: bill.description,
    dueOn: bill.dueOn,
    daysUntil: bill.daysUntil,
    amountMinCents: bill.amountMinCents,
    amountMaxCents: bill.amountMaxCents,
  };
}

export function buildDashboardFocusPlan(
  snapshot: DashboardSnapshot,
  assistantFocus: DashboardAssistantFocus | null,
): FocusPlan {
  const { kpis, bills } = snapshot;
  const overdueBills = bills
    .filter((bill) => bill.urgency === "vencida")
    .map(toFocusBill);
  const billsDueToday = bills.filter((bill) => bill.urgency === "hoje").map(toFocusBill);
  const nextBill = bills.find((bill) => bill.urgency === "proxima") ?? null;
  const hasData =
    kpis.consideredCount > 0 ||
    kpis.entriesCents !== 0 ||
    kpis.exitsCents !== 0 ||
    (assistantFocus?.openBillsCount ?? 0) > 0;

  return buildFocusPlan({
    hasData,
    entriesCents: kpis.entriesCents,
    exitsCents: kpis.exitsCents,
    netCents: kpis.netCents,
    targetCents: assistantFocus?.targetCents ?? null,
    overdueBills,
    billsDueToday,
    nextBill: nextBill ? toFocusBill(nextBill) : null,
    uncategorizedCount: assistantFocus?.uncategorizedCount ?? 0,
    suggestionCount: assistantFocus?.suggestionCount ?? 0,
    openBillsCount: assistantFocus?.openBillsCount ?? 0,
  });
}
