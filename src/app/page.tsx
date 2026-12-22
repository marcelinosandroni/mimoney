import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AppHeader } from "@/components/app-header";
import { LandingPage } from "@/components/landing-page";
import { loadAssistantOverview } from "@/features/assistant/application/assistant";
import { getDashboardSnapshot } from "@/features/dashboard/queries";
import { DashboardView } from "@/features/dashboard/ui/dashboard-view";
import { needsOnboarding } from "@/features/onboarding/queries";
import { getOwner } from "@/lib/auth/owner";

/**
 * `/` — landing for visitors without an owner session, dashboard for the
 * owner. Auth is decided on the server from the Supabase cookie session plus
 * the allowlist; the dashboard data is read under RLS and grouped by the same
 * domain layer the app and MCP use (`src/lib/domain/*`).
 *
 * The async gate sits behind a Suspense boundary because it reads cookies;
 * Next 16 (`cacheComponents`) requires uncached data inside Suspense.
 */
export default function HomePage() {
  return (
    <Suspense fallback={<HomeFallback />}>
      <HomeGate />
    </Suspense>
  );
}

function HomeFallback() {
  return (
    <div className="flex min-h-screen items-center justify-center">
      <p className="label-mono">carregando…</p>
    </div>
  );
}

async function HomeGate() {
  const owner = await getOwner();
  if (!owner) return <LandingPage />;

  // First login (no profile AND no financial data, both read under RLS) goes
  // to the onboarding flow before the dashboard.
  if (await needsOnboarding()) redirect("/onboarding");

  const [snapshot, assistant] = await Promise.all([
    getDashboardSnapshot(),
    loadAssistantOverview(),
  ]);
  return (
    <div className="min-h-screen">
      <AppHeader current="/" />
      <DashboardView
        snapshot={snapshot}
        assistant={{
          displayName: assistant.facts.profile?.displayName ?? null,
          insights: assistant.insights.slice(0, 3),
          availableCents: assistant.facts.balance.availableCents,
          focus: {
            targetCents: assistant.facts.profile
              ? assistant.facts.goalPlan.targetCents
              : null,
            uncategorizedCount: assistant.facts.uncategorizedCount,
            suggestionCount: assistant.facts.classificationSuggestions.length,
            openBillsCount: assistant.facts.data.billsOpen,
          },
        }}
      />
    </div>
  );
}
