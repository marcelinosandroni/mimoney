import { describe, expect, it } from "vitest";
import { isAllowedEmail, normalizeEmail } from "@/lib/auth/allowlist";
import {
  HOME_PATH,
  isProtectedPath,
  LOGIN_PATH,
  loginRedirectPath,
  safeNextPath,
} from "@/lib/auth/routes";

describe("auth allowlist", () => {
  const owner = "owner@example.com";

  it("accepts the owner e-mail, case-insensitively and with surrounding spaces", () => {
    expect(isAllowedEmail(owner, owner)).toBe(true);
    expect(isAllowedEmail("  OWNER@Example.COM  ", owner)).toBe(true);
    expect(isAllowedEmail(owner, "  Owner@Example.com ")).toBe(true);
  });

  it("rejects every other e-mail", () => {
    expect(isAllowedEmail("intruder@example.com", owner)).toBe(false);
    expect(isAllowedEmail("owner@example.com.br", owner)).toBe(false);
    expect(isAllowedEmail("owner+tag@example.com", owner)).toBe(false);
  });

  it("fails closed on missing or empty values", () => {
    expect(isAllowedEmail(null, owner)).toBe(false);
    expect(isAllowedEmail(undefined, owner)).toBe(false);
    expect(isAllowedEmail("", owner)).toBe(false);
    expect(isAllowedEmail(owner, null)).toBe(false);
    expect(isAllowedEmail(owner, "")).toBe(false);
    expect(isAllowedEmail("", "")).toBe(false);
  });

  it("normalizes consistently", () => {
    expect(normalizeEmail("  Owner@Example.COM ")).toBe("owner@example.com");
    expect(normalizeEmail(null)).toBe("");
  });
});

describe("route guard", () => {
  it("protects internal routes and their children only", () => {
    expect(isProtectedPath("/app")).toBe(true);
    expect(isProtectedPath("/app/settings")).toBe(true);
    expect(isProtectedPath("/lancamentos")).toBe(true);
    expect(isProtectedPath("/lancamentos/42")).toBe(true);
    expect(isProtectedPath("/")).toBe(false);
    expect(isProtectedPath("/login")).toBe(false);
    expect(isProtectedPath("/appetite")).toBe(false);
    expect(isProtectedPath("/auth/callback")).toBe(false);
  });

  it("keeps only same-origin paths as post-login targets", () => {
    expect(safeNextPath("/lancamentos?mes=12")).toBe("/lancamentos?mes=12");
    expect(safeNextPath(null)).toBe(HOME_PATH);
    expect(safeNextPath("")).toBe(HOME_PATH);
    expect(safeNextPath("https://evil.example")).toBe(HOME_PATH);
    expect(safeNextPath("//evil.example")).toBe(HOME_PATH);
    expect(safeNextPath("/\\evil.example")).toBe(HOME_PATH);
    expect(safeNextPath("/app\r\nSet-Cookie: x=1")).toBe(HOME_PATH);
    expect(safeNextPath(LOGIN_PATH)).toBe(HOME_PATH);
    expect(safeNextPath("/auth/callback")).toBe(HOME_PATH);
  });

  it("encodes the original path in the login redirect", () => {
    expect(loginRedirectPath("/lancamentos", "?mes=12")).toBe(
      `/login?next=${encodeURIComponent("/lancamentos?mes=12")}`,
    );
    expect(loginRedirectPath("/app")).toBe(`/login?next=${encodeURIComponent("/app")}`);
  });
});
