import { describe, it, expect } from "vitest";

import { hasRole, requireRole, FINANCE_ROLES, HR_ROLES, TEAM_ROLES, ROLES, ROLE_LABELS } from "@/lib/auth/roles";
import { AppError } from "@/lib/http/problem";

describe("tenant role gating (#227)", () => {
  it("ADMIN holds every gate", () => {
    for (const group of [FINANCE_ROLES, HR_ROLES, TEAM_ROLES]) {
      expect(hasRole({ role: "ADMIN" }, group)).toBe(true);
    }
  });

  it("FINANCE moves money but does not manage people or the team", () => {
    expect(hasRole({ role: "FINANCE" }, FINANCE_ROLES)).toBe(true);
    expect(hasRole({ role: "FINANCE" }, HR_ROLES)).toBe(false);
    expect(hasRole({ role: "FINANCE" }, TEAM_ROLES)).toBe(false);
  });

  it("HR manages people but does not move money or manage the team", () => {
    expect(hasRole({ role: "HR" }, HR_ROLES)).toBe(true);
    expect(hasRole({ role: "HR" }, FINANCE_ROLES)).toBe(false);
    expect(hasRole({ role: "HR" }, TEAM_ROLES)).toBe(false);
  });

  it("VIEWER holds no write gate at all", () => {
    for (const group of [FINANCE_ROLES, HR_ROLES, TEAM_ROLES]) {
      expect(hasRole({ role: "VIEWER" }, group)).toBe(false);
    }
  });

  it("requireRole returns the session it was given when allowed", () => {
    const session = { id: "u1", role: "FINANCE" as const };
    expect(requireRole(session, FINANCE_ROLES)).toBe(session);
  });

  it("requireRole throws a 403 AppError when not allowed", () => {
    try {
      requireRole({ role: "VIEWER" }, TEAM_ROLES);
      expect.unreachable("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(AppError);
      expect((e as AppError).status).toBe(403);
      // The message names the roles that would work — never the caller's own.
      expect((e as AppError).detail).toContain("Admin");
      expect((e as AppError).detail).not.toContain("Viewer");
    }
  });

  it("every role has a label", () => {
    for (const r of ROLES) expect(ROLE_LABELS[r]).toBeTruthy();
  });
});
