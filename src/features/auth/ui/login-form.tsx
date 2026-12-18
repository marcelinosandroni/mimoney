"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "@/shared/ui";
import { type LoginActionState, requestMagicLinkAction } from "../actions";

const initialState: LoginActionState = { status: "idle" };

export function LoginForm({ next }: { next: string }) {
  const [state, formAction] = useActionState(requestMagicLinkAction, initialState);

  return (
    <form action={formAction} className="mt-6 flex flex-col gap-4">
      <input type="hidden" name="next" value={next} />
      <div>
        <label htmlFor="email" className="field-label">
          E-mail
        </label>
        <input
          id="email"
          name="email"
          type="email"
          required
          autoComplete="email"
          inputMode="email"
          placeholder="voce@exemplo.com"
          className="field"
          aria-invalid={state.status === "error" ? true : undefined}
          aria-describedby={state.message ? "login-message" : undefined}
        />
      </div>

      {state.message && state.status !== "idle" ? (
        <p
          id="login-message"
          role={state.status === "error" ? "alert" : "status"}
          className={
            state.status === "error"
              ? "text-body-sm text-error"
              : "text-body-sm text-primary"
          }
        >
          {state.message}
        </p>
      ) : null}

      <SubmitButton />
    </form>
  );
}

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="lg" disabled={pending} aria-busy={pending}>
      {pending ? "Enviando..." : "Receber link de acesso"}
    </Button>
  );
}
