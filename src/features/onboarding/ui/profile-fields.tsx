import {
  FINANCIAL_GOALS,
  GOAL_LABELS,
  MARITAL_STATUS_LABELS,
  MARITAL_STATUSES,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_LABELS,
  type UserProfile,
} from "../domain/profile";

export interface ProfileFieldsDefaults {
  displayName?: string;
  age?: number | null;
  maritalStatus?: string;
  householdSize?: number | null;
  incomeContributors?: string | null;
  monthlyIncomeCents?: number | null;
  goals?: string[];
  notificationPreference?: string;
}

export function profileDefaultsFrom(profile: UserProfile | null): ProfileFieldsDefaults {
  if (!profile) return {};
  return {
    displayName: profile.displayName,
    age: profile.age,
    maritalStatus: profile.maritalStatus,
    householdSize: profile.householdSize,
    incomeContributors: profile.incomeContributors,
    monthlyIncomeCents: profile.monthlyIncomeCents,
    goals: profile.goals,
    notificationPreference: profile.notificationPreference,
  };
}

function centsToInput(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "";
  const whole = Math.floor(cents / 100);
  const fraction = String(cents % 100).padStart(2, "0");
  return `${whole},${fraction}`;
}

/**
 * Shared onboarding / profile-edit fields. Server-rendered, native FormData
 * names consumed by `parseProfileForm` in `domain/profile.ts`.
 */
export function ProfileFields({
  defaults = {},
  idPrefix = "profile",
}: {
  defaults?: ProfileFieldsDefaults;
  idPrefix?: string;
}) {
  const selectedGoals = new Set(defaults.goals ?? []);
  const marital = defaults.maritalStatus ?? "single";
  const notification = defaults.notificationPreference ?? "in_app";

  return (
    <div className="flex flex-col gap-6">
      <fieldset className="flex flex-col gap-4">
        <legend className="kicker">Sobre você</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={`${idPrefix}-name`} className="field-label">
              Como quer ser chamado(a)
            </label>
            <input
              id={`${idPrefix}-name`}
              name="display_name"
              type="text"
              required
              maxLength={80}
              defaultValue={defaults.displayName ?? ""}
              placeholder="Seu nome"
              className="field"
            />
          </div>
          <div>
            <label htmlFor={`${idPrefix}-age`} className="field-label">
              Idade (opcional)
            </label>
            <input
              id={`${idPrefix}-age`}
              name="age"
              type="number"
              min={10}
              max={130}
              inputMode="numeric"
              defaultValue={defaults.age ?? ""}
              placeholder="Ex.: 34"
              className="field tabular-nums"
            />
          </div>
          <div>
            <label htmlFor={`${idPrefix}-marital`} className="field-label">
              Situação civil
            </label>
            <select
              id={`${idPrefix}-marital`}
              name="marital_status"
              required
              defaultValue={marital}
              className="field"
            >
              {MARITAL_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {MARITAL_STATUS_LABELS[value]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${idPrefix}-household`} className="field-label">
              Pessoas na casa
            </label>
            <input
              id={`${idPrefix}-household`}
              name="household_size"
              type="number"
              required
              min={1}
              max={50}
              inputMode="numeric"
              defaultValue={defaults.householdSize ?? 1}
              className="field tabular-nums"
            />
          </div>
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-4">
        <legend className="kicker">Renda</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={`${idPrefix}-contributors`} className="field-label">
              Quem contribui para a renda (opcional)
            </label>
            <input
              id={`${idPrefix}-contributors`}
              name="income_contributors"
              type="text"
              maxLength={300}
              defaultValue={defaults.incomeContributors ?? ""}
              placeholder="Ex.: só eu / eu e meu cônjuge"
              className="field"
            />
          </div>
          <div>
            <label htmlFor={`${idPrefix}-income`} className="field-label">
              Renda mensal aproximada (opcional)
            </label>
            <input
              id={`${idPrefix}-income`}
              name="monthly_income"
              type="text"
              inputMode="decimal"
              defaultValue={centsToInput(defaults.monthlyIncomeCents)}
              placeholder="Ex.: 4500,00"
              className="field tabular-nums"
            />
          </div>
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-3">
        <legend className="kicker">Objetivos financeiros</legend>
        <div className="flex flex-wrap gap-2">
          {FINANCIAL_GOALS.map((goal) => (
            <label
              key={goal}
              className="chip tap-target flex cursor-pointer items-center gap-2 px-3"
            >
              <input
                type="checkbox"
                name="goals"
                value={goal}
                defaultChecked={selectedGoals.has(goal)}
                className="accent-[var(--color-primary)]"
              />
              {GOAL_LABELS[goal]}
            </label>
          ))}
        </div>
        <p className="text-body-sm text-text-secondary">
          Marque pelo menos um. O assistente usa esses objetivos para montar o plano.
        </p>
      </fieldset>

      <fieldset className="flex flex-col gap-3">
        <legend className="kicker">Como prefere ser avisado</legend>
        <div>
          <label htmlFor={`${idPrefix}-notification`} className="field-label">
            Canal de avisos
          </label>
          <select
            id={`${idPrefix}-notification`}
            name="notification_preference"
            required
            defaultValue={notification}
            className="field"
          >
            {NOTIFICATION_CHANNELS.map((value) => (
              <option key={value} value={value}>
                {NOTIFICATION_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
      </fieldset>
    </div>
  );
}
