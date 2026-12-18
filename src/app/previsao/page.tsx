import type { Metadata } from "next";
import { Suspense } from "react";
import { AppHeader } from "@/components/app-header";
import { PrevisaoExplorer } from "./_components/previsao-explorer";
import { getPrevisaoView } from "./queries";

export const metadata: Metadata = {
  title: "Previsão",
  description:
    "Previsão de caixa dia a dia até 31/12, com cenários e cartões em linha própria.",
};

/**
 * `/previsao` — previsão 19/12→31/12 (plan §5). Server component: reads the
 * ledger under RLS and computes every number through `lib/domain/forecast.ts`.
 * The async gate sits behind Suspense because it reads cookies (`cacheComponents`).
 */
export default function PrevisaoPage() {
  return (
    <Suspense fallback={<PrevisaoFallback />}>
      <PrevisaoGate />
    </Suspense>
  );
}

function PrevisaoFallback() {
  return (
    <div className="flex min-h-screen items-center justify-center">
      <p className="label-mono">carregando previsão…</p>
    </div>
  );
}

async function PrevisaoGate() {
  const view = await getPrevisaoView();
  return (
    <div className="min-h-screen">
      <AppHeader current="/previsao" />
      <PrevisaoExplorer view={view} />
    </div>
  );
}
