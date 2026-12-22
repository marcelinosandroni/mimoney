/**
 * Assistant facts → focus plan adapter. Pure mapping for the /assistente
 * focus band; `buildFocusPlan` holds the rules. The savings target only
 * applies when the user actually filled a profile (otherwise the 10% default
 * over entries is a heuristic, not a stated goal).
 */

import { buildFocusPlan, type FocusBill, type FocusPlan } from "@/features/focus/plan";
import type { AssistantFacts, UpcomingBillFact } from "./domain/facts";

function toFocusBill(bill: UpcomingBillFact): FocusBill {
  return {
    id: bill.id,
    description: bill.description,
    dueOn: bill.dueOn,
    daysUntil: bill.daysUntil,
    amountMinCents: bill.amountCents,
    amountMaxCents: bill.amountCents,
  };
}

export function buildAssistantFocusPlan(facts: AssistantFacts): FocusPlan {
  const overdueBills = facts.bills
    .filter((bill) => bill.urgency === "vencida")
    .map(toFocusBill);
  const billsDueToday = facts.bills
    .filter((bill) => bill.urgency === "hoje")
    .map(toFocusBill);
  const nextBillFact = facts.bills.find((bill) => bill.urgency === "semana") ?? null;
  const hasData = facts.data.accounts > 0 || facts.data.transactions > 0;

  return buildFocusPlan({
    hasData,
    entriesCents: facts.flow.entriesCents,
    exitsCents: facts.flow.exitsCents,
    netCents: facts.flow.netCents,
    targetCents: facts.profile ? facts.goalPlan.targetCents : null,
    overdueBills,
    billsDueToday,
    nextBill: nextBillFact ? toFocusBill(nextBillFact) : null,
    uncategorizedCount: facts.uncategorizedCount,
    suggestionCount: facts.classificationSuggestions.length,
    openBillsCount: facts.data.billsOpen,
  });
}
