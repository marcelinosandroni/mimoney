"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/server/supabase/server";
import { requireLancamentosOwner } from "./_lib/owner";
import { getLancamento } from "./_lib/queries";
import {
  type DeleteActionState,
  parseTransactionForm,
  type TransactionActionState,
} from "./_lib/schema";

const IdSchema = z.uuid();
const DeleteInputSchema = z.object({ id: IdSchema });

const LIST_PATH = "/lancamentos";

function describeDbError(error: { code?: string | null }): string {
  switch (error.code) {
    case "23503":
      return "Conta ou categoria inválida.";
    case "23514":
      return "Os dados não respeitam as regras do lançamento.";
    case "23505":
      return "Já existe um lançamento com esses dados.";
    case "42501":
      return "Sem permissão para alterar lançamentos.";
    default:
      return "Não foi possível salvar o lançamento. Tente novamente.";
  }
}

function revalidateLedger(): void {
  revalidatePath(LIST_PATH);
  revalidatePath("/");
}

/**
 * The manual form lists categories from both directions, so compare the
 * chosen category with the transaction direction before writing — same rule
 * the MCP write tools enforce.
 */
async function validateCategoryDirection(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  categoryId: string | null,
  direction: "in" | "out",
): Promise<string | null> {
  if (!categoryId) return null;
  const { data: category, error } = await supabase
    .from("categories")
    .select("direction")
    .eq("id", categoryId)
    .maybeSingle<{ direction: "in" | "out" }>();
  if (error) return "Não foi possível validar a categoria. Tente novamente.";
  if (!category) return "Categoria não encontrada.";
  if (category.direction !== direction) {
    return `A categoria é de ${category.direction === "in" ? "entrada" : "saída"} e não bate com a direção do lançamento.`;
  }
  return null;
}

/**
 * Create a manual transaction. Order: auth → zod (`TransactionInput`) →
 * authenticated Supabase client under RLS → revalidate/redirect.
 */
export async function createTransactionAction(
  _previous: TransactionActionState,
  formData: FormData,
): Promise<TransactionActionState> {
  await requireLancamentosOwner();

  const parsed = parseTransactionForm(formData);
  if (!parsed.success) {
    return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  }

  const supabase = await createSupabaseServerClient();
  const categoryError = await validateCategoryDirection(
    supabase,
    parsed.data.categoryId ?? null,
    parsed.data.direction,
  );
  if (categoryError) {
    return {
      ok: false,
      message: "Revise os campos destacados.",
      fieldErrors: { categoryId: categoryError },
    };
  }
  const { error } = await supabase.from("transactions").insert({
    occurred_on: parsed.data.occurredOn,
    account_id: parsed.data.accountId,
    direction: parsed.data.direction,
    amount_cents: parsed.data.amountCents,
    category_id: parsed.data.categoryId ?? null,
    description: parsed.data.description,
    detail: parsed.data.detail ?? null,
    source: parsed.data.source,
    is_refund: parsed.data.isRefund,
    refund_of_id: parsed.data.refundOfId ?? null,
    transfer_id: parsed.data.transferId ?? null,
  });

  if (error) {
    console.error("[lancamentos] create failed:", error.code, error.message);
    return { ok: false, message: describeDbError(error) };
  }

  revalidateLedger();
  redirect(`${LIST_PATH}?ok=criado`);
}

/**
 * Update one transaction. Refund flags/source are preserved from the existing
 * row (never taken from the form). Transfer legs cannot be edited one-sided;
 * the user must delete the transfer instead.
 */
export async function updateTransactionAction(
  _previous: TransactionActionState,
  formData: FormData,
): Promise<TransactionActionState> {
  await requireLancamentosOwner();

  const idParsed = IdSchema.safeParse(formData.get("id"));
  if (!idParsed.success) {
    return { ok: false, message: "Lançamento inválido." };
  }
  const id = idParsed.data;

  const existing = await getLancamento(id);
  if (!existing) {
    return { ok: false, message: "Lançamento não encontrado." };
  }
  if (existing.transferId) {
    return {
      ok: false,
      message:
        "Perna de transferência não pode ser editada individualmente. Exclua o lançamento para remover a transferência.",
    };
  }

  const parsed = parseTransactionForm(formData, {
    source: existing.source,
    isRefund: existing.isRefund,
    refundOfId: existing.refundOfId,
    transferId: null,
  });
  if (!parsed.success) {
    return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  }

  const supabase = await createSupabaseServerClient();
  const categoryError = await validateCategoryDirection(
    supabase,
    parsed.data.categoryId ?? null,
    parsed.data.direction,
  );
  if (categoryError) {
    return {
      ok: false,
      message: "Revise os campos destacados.",
      fieldErrors: { categoryId: categoryError },
    };
  }
  const { data: updated, error } = await supabase
    .from("transactions")
    .update({
      occurred_on: parsed.data.occurredOn,
      account_id: parsed.data.accountId,
      direction: parsed.data.direction,
      amount_cents: parsed.data.amountCents,
      category_id: parsed.data.categoryId ?? null,
      description: parsed.data.description,
      detail: parsed.data.detail ?? null,
    })
    .eq("id", id)
    .select("id");

  if (error) {
    console.error("[lancamentos] update failed:", error.code, error.message);
    return { ok: false, message: describeDbError(error) };
  }
  if (!updated || updated.length === 0) {
    return { ok: false, message: "Lançamento não encontrado." };
  }

  revalidateLedger();
  redirect(`${LIST_PATH}?ok=editado`);
}

/**
 * Delete a transaction. A transfer leg deletes the whole pair atomically
 * through the `delete_transfer` RPC (the DB rejects single-leg deletion).
 */
export async function deleteTransactionAction(
  _previous: DeleteActionState,
  formData: FormData,
): Promise<DeleteActionState> {
  await requireLancamentosOwner();

  const parsed = DeleteInputSchema.safeParse({ id: formData.get("id") });
  if (!parsed.success) {
    return { ok: false, message: "Lançamento inválido." };
  }

  const existing = await getLancamento(parsed.data.id);
  if (!existing) {
    return { ok: false, message: "Lançamento não encontrado." };
  }

  const supabase = await createSupabaseServerClient();
  if (existing.transferId) {
    const { error } = await supabase.rpc("delete_transfer", {
      p_transfer_id: existing.transferId,
    });
    if (error) {
      console.error("[lancamentos] delete transfer failed:", error.code, error.message);
      return { ok: false, message: describeDbError(error) };
    }
  } else {
    const { data: deleted, error } = await supabase
      .from("transactions")
      .delete()
      .eq("id", existing.id)
      .select("id");
    if (error) {
      console.error("[lancamentos] delete failed:", error.code, error.message);
      return { ok: false, message: describeDbError(error) };
    }
    if (!deleted || deleted.length === 0) {
      return { ok: false, message: "Lançamento não encontrado." };
    }
  }

  revalidateLedger();
  redirect(`${LIST_PATH}?ok=excluido`);
}
