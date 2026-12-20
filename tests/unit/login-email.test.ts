import { describe, expect, it } from "vitest";
import { hasLoginEmail, normalizeEmail } from "@/lib/auth/login-email";
import {
  HOME_PATH,
  isProtectedPath,
  LOGIN_PATH,
  loginRedirectPath,
  safeNextPath,
} from "@/lib/auth/routes";

describe("login e-mail (multiuser)", () => {
  it("accepts ANY valid e-mail, not just the owner", () => {
    expect(hasLoginEmail("owner@example.com")).toBe(true);
    expect(hasLoginEmail("intruder@example.com")).toBe(true);
    expect(hasLoginEmail("mimoney-teste+1@gmail.com")).toBe(true);
    expect(hasLoginEmail("  SECOND@Example.COM  ")).toBe(true);
  });

  it("fails closed on missing or malformed values", () => {
    expect(hasLoginEmail(null)).toBe(false);
    expect(hasLoginEmail(undefined)).toBe(false);
    expect(hasLoginEmail("")).toBe(false);
    expect(hasLoginEmail("   ")).toBe(false);
    expect(hasLoginEmail("not-an-email")).toBe(false);
    expect(hasLoginEmail("a@b")).toBe(false);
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
    expect(safeNextPath("/app\r\nSet-Cookie: ***")).toBe(HOME_PATH);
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
