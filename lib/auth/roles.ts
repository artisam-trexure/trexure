import type { Role } from "@/lib/generated/prisma/client";
import { AppError } from "@/lib/http/problem";

/**
 * Tenant role gating (#227).
 *
 * `Role` is a per-tenant role — every self-signup becomes ADMIN of its own
 * workspace. It is NOT the platform-operator boundary; that is
 * `User.isPlatformAdmin` (see `requirePlatformAdmin`), which self-signup never
 * grants and which no invitation can hand out.
 *
 * - **ADMIN** — owns the workspace: everything below, plus managing the team
 *   and its settings (view key, payout provider, webhooks, API keys).
 * - **FINANCE** — moves money and reads the reports (payouts, advances,
 *   conversions, disclosure links, reconciliation).
 * - **HR** — manages people and compensation (employees, roles, packages).
 * - **VIEWER** — read-only. The default for a new invite, and where the old
 *   ambiguous `MEMBER` role landed in the migration.
 */
export const ROLES = ["ADMIN", "FINANCE", "HR", "VIEWER"] as const satisfies readonly Role[];

/** Money movement + financial reporting. */
export const FINANCE_ROLES = ["ADMIN", "FINANCE"] as const satisfies readonly Role[];
/** People and compensation management. */
export const HR_ROLES = ["ADMIN", "HR"] as const satisfies readonly Role[];
/** Pay figures needed both to run HR and to approve an advance or conversion. */
export const PAY_READ_ROLES = ["ADMIN", "FINANCE", "HR"] as const satisfies readonly Role[];
/**
 * Workspace settings and credentials. ADMIN only: replacing the view key makes
 * earlier payments unreadable, and an API key can create payments.
 */
export const SETTINGS_ROLES = ["ADMIN"] as const satisfies readonly Role[];
/** Team management — deliberately ADMIN only. */
export const TEAM_ROLES = ["ADMIN"] as const satisfies readonly Role[];

export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: "Admin",
  FINANCE: "Finance",
  HR: "HR",
  VIEWER: "Viewer",
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  ADMIN: "Full access, including managing the team.",
  FINANCE: "Move money and read financial reports.",
  HR: "Manage employees and compensation.",
  VIEWER: "Read-only access.",
};

/** True when the session holds any of the allowed roles. */
export function hasRole(session: { role: Role }, allowed: readonly Role[]): boolean {
  return allowed.includes(session.role);
}

/**
 * Throw 403 unless the session holds one of `allowed`. Call AFTER
 * `requireSession()` so an unauthenticated caller still gets a 401, not a 403.
 */
export function requireRole<T extends { role: Role }>(session: T, allowed: readonly Role[]): T {
  if (!hasRole(session, allowed)) {
    throw new AppError(
      403,
      "Forbidden",
      `This action requires one of these roles: ${allowed.map((r) => ROLE_LABELS[r]).join(", ")}.`,
    );
  }
  return session;
}
