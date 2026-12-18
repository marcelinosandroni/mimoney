"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { type DeleteActionState, INITIAL_DELETE_ACTION_STATE } from "../_lib/schema";
import { deleteTransactionAction } from "../actions";

interface DeleteTransactionFormProps {
  id: string;
  description: string;
  isTransfer: boolean;
}

function DeleteSubmit({ isTransfer }: { isTransfer: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      aria-busy={pending}
      className="btn-ghost tap-target whitespace-nowrap text-error hover:text-error"
    >
      {pending ? "Excluindo…" : isTransfer ? "Excluir par" : "Excluir"}
    </button>
  );
}

/** Delete with a native confirm; a transfer leg removes both legs at once. */
export function DeleteTransactionForm({
  id,
  description,
  isTransfer,
}: DeleteTransactionFormProps) {
  const [state, formAction] = useActionState<DeleteActionState, FormData>(
    deleteTransactionAction,
    INITIAL_DELETE_ACTION_STATE,
  );

  const confirmMessage = isTransfer
    ? `Excluir a transferência "${description}"? As duas pernas (origem e destino) serão removidas.`
    : `Excluir o lançamento "${description}"? Esta ação não pode ser desfeita.`;

  return (
    <form
      action={formAction}
      className="inline-flex flex-col items-end gap-1"
      onSubmit={(event) => {
        if (typeof window !== "undefined" && !window.confirm(confirmMessage)) {
          event.preventDefault();
        }
      }}
    >
      <input type="hidden" name="id" value={id} />
      <DeleteSubmit isTransfer={isTransfer} />
      {state.message ? (
        <span role="alert" className="max-w-56 text-right text-body-sm text-error">
          {state.message}
        </span>
      ) : null}
    </form>
  );
}
