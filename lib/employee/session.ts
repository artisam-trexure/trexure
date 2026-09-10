import "server-only";
import { randomBytes, createHash } from "node:crypto";
import { cookies } from "next/headers";

import { prisma } from "@/lib/db";
import { AppError } from "@/lib/http/problem";
import { EMPLOYEE_SESSION_COOKIE_NAME } from "./cookie";

/**
 * Employee-portal session (#233) — the third persona, alongside the tenant
 * `User` (lib/auth/session.ts) and the global `Receiver`
 * (lib/receiver/session.ts).
 *
 * Same sliding + absolute TTL policy as the other two, and deliberately the
 * same shape, so there is one session model to reason about rather than three.
 * What differs is scope: this session carries a `tenantId` AND an `employeeId`,
 * and every read made on its behalf is constrained by both.
 *
 * **Employment status is re-checked on every request**, not just at login. An
 * employee who is terminated mid-session must lose access immediately; deleting
 * their sessions at the moment of deactivation is the fast path, and this check
 * is what makes it true even if that path is ever missed. TERMINATED is the
 * only status that loses access, here and in `verifyEmployeeCredentials` and
 * `setEmploymentStatus` alike.
 */
export type SessionEmployee = {
  employeeUserId: string;
  employeeId: string;
  tenantId: string;
  email: string;
  name: string;
};

const SLIDING_TTL_MS = 1000 * 60 * 60 * 24; // 24h sliding window
const ABSOLUTE_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7d hard cap

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function cookieOptions(maxAgeSec: number) {
  return {
    httpOnly: true,
    secure: true,
    sameSite: "lax" as const,
    path: "/", // required for __Host- prefix; never set Domain.
    maxAge: maxAgeSec,
  };
}

export async function createEmployeeSession(
  employeeUserId: string,
  tenantId: string,
  ip?: string,
  ua?: string,
): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SLIDING_TTL_MS);
  await prisma.employeeSession.create({
    data: { employeeUserId, tenantId, tokenHash: hashToken(token), expiresAt, ip, userAgent: ua },
  });
  const store = await cookies();
  store.set(EMPLOYEE_SESSION_COOKIE_NAME, token, cookieOptions(Math.floor(ABSOLUTE_TTL_MS / 1000)));
}

export async function getEmployeeSession(): Promise<SessionEmployee | null> {
  const store = await cookies();
  const token = store.get(EMPLOYEE_SESSION_COOKIE_NAME)?.value;
  if (!token) return null;

  const session = await prisma.employeeSession.findUnique({
    where: { tokenHash: hashToken(token) },
    include: {
      employeeUser: {
        include: { employee: { select: { id: true, name: true, status: true, tenantId: true } } },
      },
    },
  });
  if (!session) return null;

  const now = Date.now();
  const absoluteExpiry = session.createdAt.getTime() + ABSOLUTE_TTL_MS;
  if (session.expiresAt.getTime() <= now || now >= absoluteExpiry) {
    await prisma.employeeSession.delete({ where: { id: session.id } }).catch(() => undefined);
    return null;
  }

  const { employeeUser } = session;
  // Terminated mid-session, or never finished activating: the cookie is real,
  // the account is not usable. Drop the session rather than leaving it to
  // expire. ON_LEAVE deliberately keeps access — still employed, still has
  // payslips to read — and `setEmploymentStatus` agrees, so no status revokes
  // sessions that this reader would then let straight back in.
  if (employeeUser.employee.status === "TERMINATED" || employeeUser.passwordHash === null) {
    await prisma.employeeSession.deleteMany({ where: { employeeUserId: employeeUser.id } });
    return null;
  }

  const renewed = Math.min(now + SLIDING_TTL_MS, absoluteExpiry);
  if (renewed > session.expiresAt.getTime()) {
    await prisma.employeeSession.update({ where: { id: session.id }, data: { expiresAt: new Date(renewed) } });
  }

  return {
    employeeUserId: employeeUser.id,
    employeeId: employeeUser.employeeId,
    tenantId: employeeUser.tenantId,
    email: employeeUser.email,
    name: employeeUser.employee.name,
  };
}

export async function destroyEmployeeSession(): Promise<void> {
  const store = await cookies();
  const token = store.get(EMPLOYEE_SESSION_COOKIE_NAME)?.value;
  if (token) {
    await prisma.employeeSession.deleteMany({ where: { tokenHash: hashToken(token) } });
  }
  store.delete(EMPLOYEE_SESSION_COOKIE_NAME);
}

export async function requireEmployeeSession(): Promise<SessionEmployee> {
  const employee = await getEmployeeSession();
  if (!employee) throw new AppError(401, "Unauthorized", "Employee authentication required.");
  return employee;
}

/**
 * Revoke every session for an employee. Called when their employment status
 * changes away from ACTIVE, and on a password reset.
 */
export async function revokeEmployeeSessions(employeeId: string): Promise<number> {
  const { count } = await prisma.employeeSession.deleteMany({
    where: { employeeUser: { employeeId } },
  });
  return count;
}
