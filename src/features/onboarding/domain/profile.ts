import { z } from "zod";
import { parseBrlToCents } from "@/lib/domain/bills";

/**
 * User onboarding profile domain — pure, no I/O.
 *
 * One profile per authenticated user (`user_profiles.user_id = auth.uid()`).
 * The onboarding answers drive the assistant: name, age, marital status,
 * household, income contributors, approximate monthly income and goals.
 */

export const MARITAL_STATUSES = ["single", "married", "stable_union", "other"] as const;
export type MaritalStatus = (typeof MARITAL_STATUSES)[number];

export const FINANCIAL_GOALS = [
  "save",
  "pay_debt",
  "invest",
  "control_spending",
  "other",
] as const;
export type FinancialGoal = (typeof FINANCIAL_GOALS)[number];

export const NOTIFICATION_CHANNELS = ["email", "whatsapp", "in_app", "none"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const MARITAL_STATUS_LABELS: Record<MaritalStatus, string> = {
  single: "Solteiro(a)",
  married: "Casado(a)",
  stable_union: "União estável",
  other: "Outro",
};

export const GOAL_LABELS: Record<FinancialGoal, string> = {
  save: "Economizar",
  pay_debt: "Sair das dívidas",
  invest: "Investir",
  control_spending: "Controlar gastos",
  other: "Outro objetivo",
};

export const NOTIFICATION_LABELS: Record<NotificationChannel, string> = {
  email: "E-mail",
  whatsapp: "WhatsApp",
  in_app: "No app",
  none: "Não quero avisos",
};

export const UserProfileInputSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(1, { error: "Informe como quer ser chamado." })
    .max(80, { error: "Nome muito longo (máximo 80 caracteres)." }),
  age: z.number().int().min(10).max(130).nullable(),
  maritalStatus: z.enum(MARITAL_STATUSES),
  householdSize: z.number().int().min(1).max(50),
  incomeContributors: z.string().trim().max(300).nullable(),
  monthlyIncomeCents: z.number().int().min(0).nullable(),
  goals: z.array(z.enum(FINANCIAL_GOALS)).min(1),
  notificationPreference: z.enum(NOTIFICATION_CHANNELS),
});
export type UserProfileInput = z.infer<typeof UserProfileInputSchema>;

export interface UserProfile extends UserProfileInput {
  userId: string;
  onboardingCompletedAt: string | null;
  onboardingSkippedAt: string | null;
}

export interface RawUserProfileRow {
  user_id: string;
  display_name: string | null;
  age: number | null;
  marital_status: string | null;
  household_size: number | null;
  income_contributors: string | null;
  monthly_income_cents: number | null;
  goals: string[] | null;
  notification_preference: string | null;
  onboarding_completed_at: string | null;
  onboarding_skipped_at: string | null;
}

export type ProfileFormParse =
  | { ok: true; data: UserProfileInput }
  | { ok: false; messages: string[] };

function numberOrNull(raw: FormDataEntryValue | null): number | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (text === "") return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : Number.NaN;
}

function moneyOrNull(raw: FormDataEntryValue | null): number | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (text === "") return null;
  try {
    return parseBrlToCents(text);
  } catch {
    return Number.NaN;
  }
}

function textOrNull(raw: FormDataEntryValue | null): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  return text === "" ? null : text;
}

/** Parses the onboarding / profile edit form (native FormData field names). */
export function parseProfileForm(formData: FormData): ProfileFormParse {
  const rawAge = numberOrNull(formData.get("age"));
  const rawHousehold = numberOrNull(formData.get("household_size"));
  const rawIncome = moneyOrNull(formData.get("monthly_income"));
  const rawGoals = formData
    .getAll("goals")
    .filter((value): value is string => typeof value === "string");

  const candidate = {
    displayName: formData.get("display_name") ?? "",
    age: rawAge === null ? null : rawAge,
    maritalStatus: formData.get("marital_status") ?? "",
    householdSize: rawHousehold ?? 1,
    incomeContributors: textOrNull(formData.get("income_contributors")),
    monthlyIncomeCents: rawIncome === null ? null : rawIncome,
    goals: rawGoals,
    notificationPreference: formData.get("notification_preference") ?? "in_app",
  };

  const parsed = UserProfileInputSchema.safeParse(candidate);
  if (parsed.success) {
    return { ok: true, data: parsed.data };
  }
  const messages = parsed.error.issues.map((issue) => issue.message);
  return { ok: false, messages };
}

export function mapUserProfileRow(row: RawUserProfileRow): UserProfile {
  const marital = MARITAL_STATUSES.includes(row.marital_status as MaritalStatus)
    ? (row.marital_status as MaritalStatus)
    : "other";
  const notification = NOTIFICATION_CHANNELS.includes(
    row.notification_preference as NotificationChannel,
  )
    ? (row.notification_preference as NotificationChannel)
    : "in_app";
  const goals = (row.goals ?? []).filter((goal): goal is FinancialGoal =>
    FINANCIAL_GOALS.includes(goal as FinancialGoal),
  );
  return {
    userId: row.user_id,
    displayName: row.display_name ?? "",
    age: row.age,
    maritalStatus: marital,
    householdSize: row.household_size ?? 1,
    incomeContributors: row.income_contributors,
    monthlyIncomeCents: row.monthly_income_cents,
    goals,
    notificationPreference: notification,
    onboardingCompletedAt: row.onboarding_completed_at,
    onboardingSkippedAt: row.onboarding_skipped_at,
  };
}

/** Rows written on save (upsert keyed by user_id). */
export function toProfileRow(input: UserProfileInput, userId: string) {
  return {
    user_id: userId,
    display_name: input.displayName,
    age: input.age,
    marital_status: input.maritalStatus,
    household_size: input.householdSize,
    income_contributors: input.incomeContributors,
    monthly_income_cents: input.monthlyIncomeCents,
    goals: input.goals,
    notification_preference: input.notificationPreference,
    onboarding_completed_at: new Date().toISOString(),
    onboarding_skipped_at: null,
  };
}
