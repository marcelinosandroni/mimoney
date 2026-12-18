import { formatCents } from "@/lib/format/currency";
import { Badge } from "@/shared/ui/badge";
import { formatCompetence } from "../_lib/money";
import type { PayrollRunRow } from "../_lib/queries";

function irrfModeLabel(mode: "dependent" | "simplified"): string {
  return mode === "simplified" ? "simplificado" : "dependentes";
}

function Line({
  label,
  value,
  tone = "secondary",
}: {
  label: string;
  value: string;
  tone?: "secondary" | "error" | "primary";
}) {
  const toneClass =
    tone === "error"
      ? "text-error"
      : tone === "primary"
        ? "text-primary"
        : "text-text-secondary";
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border-subtle py-2.5">
      <dt className="text-body-sm text-text-secondary">{label}</dt>
      <dd
        className={`whitespace-nowrap text-body-sm font-semibold tabular-nums ${toneClass}`}
      >
        {value}
      </dd>
    </div>
  );
}

/**
 * Latest run breakdown — values come from the persisted `payroll_runs` row
 * (already computed by `lib/domain/payroll.ts`); this component only formats.
 */
export function PayrollLatest({ run }: { run: PayrollRunRow | undefined }) {
  if (!run) {
    return (
      <section className="card" aria-labelledby="payroll-latest-heading">
        <p className="label-mono">último cálculo</p>
        <h2 id="payroll-latest-heading" className="mt-2 text-headline-sm">
          Nenhum run salvo ainda
        </h2>
        <p className="mt-3 text-body-md text-text-secondary">
          Use o formulário com os padrões do holerite de 31/12 para calcular o líquido (R$
          2.422,93) e gravar o primeiro run.
        </p>
      </section>
    );
  }

  const deductionItems = [
    { label: "Vale", cents: run.valeCents },
    { label: "INSS", cents: run.inssCents },
    { label: "IRRF", cents: run.irrfCents },
    { label: "Saúde", cents: run.healthCents },
    { label: "Dental", cents: run.dentalCents },
    { label: "Outros descontos", cents: run.otherDeductionsCents },
  ].filter((item) => item.cents > 0);

  return (
    <section className="card" aria-labelledby="payroll-latest-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="label-mono">último cálculo · competência</p>
          <h2 id="payroll-latest-heading" className="mt-2 text-headline-sm">
            Líquido {formatCompetence(run.competence)} · {formatCents(run.netCents)}
          </h2>
        </div>
        <Badge variant="outline">
          {run.detail ? `irrf ${irrfModeLabel(run.detail.irrfMode)}` : "run salvo"}
        </Badge>
      </div>

      <dl className="mt-6">
        <Line label="Salário bruto" value={formatCents(run.grossCents)} tone="primary" />
        {deductionItems.map((item) => (
          <Line
            key={item.label}
            label={`(−) ${item.label}`}
            value={formatCents(item.cents)}
            tone="error"
          />
        ))}
        <Line
          label="Total de descontos"
          value={formatCents(run.grossCents - run.netCents)}
          tone="error"
        />
        <Line label="Salário líquido" value={formatCents(run.netCents)} tone="primary" />
      </dl>

      {run.detail ? (
        <p className="mt-5 text-body-sm text-text-secondary">
          Base IRRF {formatCents(run.detail.irrfBaseCents)} · base INSS{" "}
          {formatCents(run.detail.inssBaseCents)} · IRRF{" "}
          {(run.detail.irrfRateBps / 100).toLocaleString("pt-BR", {
            maximumFractionDigits: 2,
          })}
          % (− {formatCents(run.detail.irrfBracketDeductionCents)})
        </p>
      ) : null}
    </section>
  );
}
