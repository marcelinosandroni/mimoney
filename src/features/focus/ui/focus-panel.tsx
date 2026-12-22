import { cn } from "@/shared/lib/cn";
import type { FocusPlan, FocusTone } from "../plan";

const BAR_TONE: Record<FocusTone, string> = {
  positive: "bg-primary",
  info: "bg-secondary",
  warning: "bg-error",
};

/**
 * "Seu progresso e o próximo passo" — the focus band shared by the dashboard
 * and the assistant. One progress bar, exactly one 2-minute next step with a
 * single CTA, and the real micro-wins on the side. Server component; every
 * string comes from `buildFocusPlan`.
 */
export function FocusPanel({
  plan,
  periodLabel,
  testId = "focus-panel",
}: {
  plan: FocusPlan;
  periodLabel?: string;
  testId?: string;
}) {
  const { progress, nextStep, wins } = plan;
  const barPercent = Math.round(progress.ratio * 100);
  const ariaNow = Math.max(0, Math.min(100, barPercent));

  return (
    <section
      aria-labelledby={`${testId}-heading`}
      className="mt-8 rounded-xl border border-primary/30 bg-primary/5 p-5 md:p-6"
      data-testid={testId}
    >
      <p className="kicker">
        <span className="status-dot" aria-hidden="true" />
        foco de agora{periodLabel ? ` · ${periodLabel}` : ""}
      </p>
      <h2
        id={`${testId}-heading`}
        className="mt-3 text-headline-md font-extrabold tracking-tight text-balance"
      >
        Seu progresso e o próximo passo
      </h2>

      <div className="mt-5 grid gap-5 lg:grid-cols-5">
        <div className="flex flex-col gap-5 lg:col-span-3">
          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <p className="text-body-md font-semibold text-text-primary">
                {progress.label}
              </p>
              <span className="label-mono text-primary">{progress.caption}</span>
            </div>
            <div
              className="mt-3 h-3 w-full overflow-hidden rounded-full border border-border-subtle bg-surface-overlay"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={ariaNow}
              aria-label={progress.ariaLabel}
            >
              <div
                className={cn("h-full rounded-full", BAR_TONE[progress.tone])}
                style={{ width: `${Math.max(2, ariaNow)}%` }}
                data-testid="focus-progress-fill"
              />
            </div>
            <p className="mt-2 text-body-sm text-text-secondary">{progress.detail}</p>
          </div>

          <div
            className="rounded-lg border border-border-subtle bg-surface-raised px-4 py-4"
            data-testid="next-step"
          >
            <p className="label-mono text-primary">
              próximo passo · {nextStep.minutes} min
            </p>
            <h3 className="mt-2 text-headline-sm font-bold text-text-primary">
              {nextStep.title}
            </h3>
            <p className="mt-2 text-body-sm text-text-secondary">{nextStep.body}</p>
            <a
              href={nextStep.href}
              className="btn-primary tap-target mt-4 px-4"
              data-testid="next-step-cta"
              data-focus-step={nextStep.kind}
            >
              {nextStep.ctaLabel}
            </a>
          </div>
        </div>

        <div
          className="rounded-lg border border-border-subtle bg-surface-raised px-4 py-4 lg:col-span-2"
          data-testid="micro-wins"
        >
          <p className="label-mono">micro-vitórias</p>
          {wins.length > 0 ? (
            <ul className="mt-3 flex flex-col gap-2.5">
              {wins.map((win) => (
                <li
                  key={win.id}
                  className="flex items-start gap-2 text-body-sm text-text-primary"
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 12 12"
                    className="mt-1 h-3.5 w-3.5 shrink-0 text-primary"
                  >
                    <path
                      d="M2 6.4 4.6 9 10 3"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span>{win.label}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-body-sm text-text-secondary">
              Cada lançamento vira uma vitória aqui. O próximo passo ao lado é o começo.
            </p>
          )}
          <p className="mt-4 text-body-sm text-text-secondary">
            Coisas pequenas que já estão certas — sem meta impossível.
          </p>
        </div>
      </div>
    </section>
  );
}
