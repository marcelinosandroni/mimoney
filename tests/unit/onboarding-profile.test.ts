import { describe, expect, it } from "vitest";
import {
  mapUserProfileRow,
  parseProfileForm,
  toProfileRow,
} from "@/features/onboarding/domain/profile";

function form(entries: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    if (Array.isArray(value)) {
      for (const item of value) data.append(key, item);
    } else {
      data.set(key, value);
    }
  }
  return data;
}

describe("onboarding profile form", () => {
  it("parses a complete onboarding answer", () => {
    const parsed = parseProfileForm(
      form({
        display_name: "  Ana Paula ",
        age: "34",
        marital_status: "stable_union",
        household_size: "3",
        income_contributors: "eu e meu companheiro",
        monthly_income: "4.500,50",
        goals: ["save", "pay_debt"],
        notification_preference: "whatsapp",
      }),
    );
    expect(parsed).toEqual({
      ok: true,
      data: {
        displayName: "Ana Paula",
        age: 34,
        maritalStatus: "stable_union",
        householdSize: 3,
        incomeContributors: "eu e meu companheiro",
        monthlyIncomeCents: 450050,
        goals: ["save", "pay_debt"],
        notificationPreference: "whatsapp",
      },
    });
  });

  it("allows optional fields to be empty", () => {
    const parsed = parseProfileForm(
      form({
        display_name: "Bruno",
        age: "",
        marital_status: "single",
        household_size: "1",
        income_contributors: "",
        monthly_income: "",
        goals: ["control_spending"],
        notification_preference: "in_app",
      }),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.age).toBeNull();
      expect(parsed.data.incomeContributors).toBeNull();
      expect(parsed.data.monthlyIncomeCents).toBeNull();
    }
  });

  it("rejects missing name and missing goals", () => {
    const parsed = parseProfileForm(
      form({
        display_name: "   ",
        marital_status: "single",
        household_size: "1",
        notification_preference: "email",
      }),
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.messages.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("maps a database row and builds the upsert row", () => {
    const mapped = mapUserProfileRow({
      user_id: "u-1",
      display_name: "Ana",
      age: 34,
      marital_status: "married",
      household_size: 2,
      income_contributors: "eu",
      monthly_income_cents: 300000,
      goals: ["invest", "bogus"],
      notification_preference: "email",
      onboarding_completed_at: "2026-12-20T12:00:00Z",
      onboarding_skipped_at: null,
    });
    expect(mapped.goals).toEqual(["invest"]);
    expect(mapped.maritalStatus).toBe("married");

    const row = toProfileRow(
      {
        displayName: "Ana",
        age: 34,
        maritalStatus: "married",
        householdSize: 2,
        incomeContributors: "eu",
        monthlyIncomeCents: 300000,
        goals: ["invest"],
        notificationPreference: "email",
      },
      "u-1",
    );
    expect(row.user_id).toBe("u-1");
    expect(row.onboarding_completed_at).toBeTruthy();
    expect(row.onboarding_skipped_at).toBeNull();
  });
});
