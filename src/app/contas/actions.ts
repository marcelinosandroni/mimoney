"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";
import { requireContasOwner } from "./_lib/owner";
import {
  type PayBillActionState,
  parsePayBillForm,
  resolveBillPayment,
} from "./_lib/pay";
import { fetchContaBill } from "./_lib/queries";

const CONTAS_PATH = "/contas";

function describeDbError(error: { code?: string | null }): string {
  switch (error.code) {
    case "23503":
      return "Conta ou categoria inválida.";
    case "23514":
      return "Os dados não respeitam as regras do lançamento.";
    case "23505":
      return "Já existe um lançamento com esses dados.";
    case "42501":
      return "Sem permissão para pagar contas.";
    default:
      return "Não foi possível registrar o pagamento. Tente novamente.";
  }
}

function revalidateContas(): void {
  revalidatePath(CONTAS_PATH);
  revalidatePath("/lancamentos");
  revalidatePath("/");
  revalidatePath("/previsao");
}

/**
 * Marks a bill as paid (`pago` for pagar, `recebido` for receber) and creates
 * exactly one ledger transaction linked via `bills.paid_transaction_id`.
 *
 * Idempotency: `transactions.external_hash` is deterministic
 * (`bill:<bill_id>:<YYYY-MM>`) and unique, so a double click / retry can never
 * insert a second transaction; a bill that already has `paid_transaction_id`
 * (or is no longer `aberto`) is refused up front. When the bill is `monthly`
 * with a `due_on`, its next occurrence (`<base>-<YYYY-MM>`, due + 1 month) is
 * created with `on conflict do nothing`, so it is deterministic too.
 */
export async function payBillAction(
  _previous: PayBillActionState,
  formData: FormData,
): Promise<PayBillActionState> {
  const owner = await requireContasOwner();

  const parsed = parsePayBillForm(formData);
  if (!parsed.success) {
    return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  }

  const bill = await fetchContaBill(parsed.data.billId);
  if (!bill) {
    return { ok: false, message: "Conta não encontrada." };
  }

  const resolution = resolveBillPayment(bill, {
    accountId: parsed.data.accountId,
    occurredOn: parsed.data.occurredOn,
    amountCents: parsed.data.amountCents ?? null,
    categoryId: parsed.data.categoryId ?? null,
  });
  if (!resolution.ok) {
    return {
      ok: false,
      message: resolution.message,
      ...(resolution.fieldErrors ? { fieldErrors: resolution.fieldErrors } : {}),
    };
  }

  const { transaction, billStatus, nextBill } = resolution;
  const supabase = await createSupabaseServerClient();

  // 1. Insert the transaction; a concurrent retry collides on external_hash.
  let transactionId: string | null = null;
  let insertedByThisCall = false;
  const { data: inserted, error: insertError } = await supabase
    .from("transactions")
    .insert({
      occurred_on: transaction.occurredOn,
      account_id: transaction.accountId,
      direction: transaction.direction,
      amount_cents: transaction.amountCents,
      category_id: transaction.categoryId,
      description: transaction.description,
      detail: transaction.detail,
      source: "manual",
      external_hash: transaction.externalHash,
    })
    .select("id")
    .single<{ id: string }>();

  if (insertError) {
    if (insertError.code !== "23505") {
      console.error("[contas] pay insert failed:", insertError.code, insertError.message);
      return { ok: false, message: describeDbError(insertError) };
    }
    // Same hash already exists: idempotent retry. Reuse that transaction.
    const { data: existing, error: existingError } = await supabase
      .from("transactions")
      .select("id")
      .eq("external_hash", transaction.externalHash)
      .maybeSingle<{ id: string }>();
    if (existingError || !existing) {
      console.error(
        "[contas] pay lookup failed:",
        existingError?.code,
        existingError?.message,
      );
      return { ok: false, message: describeDbError(insertError) };
    }
    transactionId = existing.id;
  } else if (inserted) {
    transactionId = inserted.id;
    insertedByThisCall = true;
  }

  if (!transactionId) {
    return { ok: false, message: describeDbError(insertError ?? {}) };
  }

  // 2. Link the bill only if it is still unpaid (guard against races).
  const { data: linked, error: linkError } = await supabase
    .from("bills")
    .update({ status: billStatus, paid_transaction_id: transactionId })
    .eq("id", bill.id)
    .is("paid_transaction_id", null)
    .select("id")
    .returns<{ id: string }[]>();

  if (linkError) {
    console.error("[contas] pay link failed:", linkError.code, linkError.message);
    if (insertedByThisCall) {
      await supabase.from("transactions").delete().eq("id", transactionId);
    }
    return { ok: false, message: describeDbError(linkError) };
  }

  if (!linked || linked.length === 0) {
    // Another call linked the bill in between; drop our orphan transaction.
    if (insertedByThisCall) {
      await supabase.from("transactions").delete().eq("id", transactionId);
    }
    return {
      ok: false,
      message: "Esta conta já foi paga: o lançamento vinculado já existe.",
    };
  }

  // 3. Recurring monthly bill → next occurrence (deterministic id, no dupes).
  if (nextBill) {
    const { error: nextError } = await supabase.from("bills").upsert(
      {
        owner_id: owner.id,
        id: nextBill.id,
        kind: nextBill.kind,
        description: nextBill.description,
        amount_min_cents: nextBill.amountMinCents,
        amount_max_cents: nextBill.amountMaxCents,
        precision: nextBill.precision,
        due_on: nextBill.dueOn,
        status: "aberto",
        recurrence: nextBill.recurrence,
        source: nextBill.source,
        note: nextBill.note,
        priority: nextBill.priority,
        paid_transaction_id: null,
      },
      { onConflict: "owner_id,id", ignoreDuplicates: true },
    );
    if (nextError) {
      // The payment already landed; don't roll it back over the recurrence.
      console.error(
        "[contas] next occurrence failed:",
        nextError.code,
        nextError.message,
      );
    }
  }

  revalidateContas();

  const params = new URLSearchParams({ pago: bill.id });
  if (nextBill) {
    params.set("prox", nextBill.id);
    if (nextBill.dueOn) params.set("proxVenc", nextBill.dueOn);
  }
  redirect(`${CONTAS_PATH}?${params.toString()}`);
}
