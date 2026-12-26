import "server-only";
import { randomBytes, createHash } from "node:crypto";

import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/log";
import { AppError } from "@/lib/http/problem";
import { hashPassword } from "@/lib/auth/password";
import { getEmailProvider } from "@/lib/email/provider";
import { buildEmployeeActivationEmail } from "@/lib/email/templates";
import { track } from "../analytics";

/**
 * Employee-portal invitation and activation (#233).
 *
 * The same shape as the claim link (#81) and the team invitation (#227): the
 * emailed token IS the credential, only its sha256 is stored, it expires, and
 * it works once. What it authorizes is narrow — setting the password on one
 * `EmployeeUser`, nothing else — so a leaked link costs that one account's
 * activation and no data.
 *
 * The token is never logged, and no failure path distinguishes "no such token"
 * from "expired" from "already used": all three are the same refusal, so a
 * holder of a guessed token learns nothing from the response.
 */

const ACTIVATION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

/** `${APP_URL}/portal/activate?t=<token>` — the CTA target in the email. */
export function buildActivationUrl(token: string): string {
  return `${env.APP_URL.replace(/\/$/, "")}/portal/activate?t=${token}`;
}

/**
 * Create (or re-issue) the portal login for an employee and return the raw
 * token. Re-inviting rotates the token, which invalidates any earlier email —
 * the safer default, and the same choice `createClaimLink` makes.
 *
 * Re-inviting an ALREADY ACTIVATED employee is refused rather than silently
 * turned into a password reset: that is a different action with a different
 * blast radius, and it should not be reachable by clicking "invite" twice.
 */
export async function inviteEmployee(tenantId: string, employeeId: string): Promise<string> {
  const employee = await prisma.employee.findFirst({
    where: { id: employeeId, tenantId },
    select: { id: true, email: true, status: true, login: { select: { id: true, activatedAt: true } } },
  });
  if (!employee) {
    throw new AppError(404, "Not found", "No such employee in this workspace.");
  }
  if (employee.status === "TERMINATED") {
    throw new AppError(409, "Inactive employee", "A terminated employee cannot be given portal access.");
  }
  if (employee.login?.activatedAt) {
    throw new AppError(409, "Already activated", "This employee has already set a password.");
  }

  const token = randomBytes(32).toString("base64url");
  const data = {
    activationTokenHash: hashToken(token),
    activationExpiresAt: new Date(Date.now() + ACTIVATION_TTL_MS),
  };

  await prisma.employeeUser.upsert({
    where: { employeeId },
    create: { tenantId, employeeId, email: employee.email, ...data },
    update: data,
  });

  return token;
}

/**
 * Set the password behind an activation token.
 *
 * Single-use: the token hash is cleared in the same conditional update that
 * writes the password, so two concurrent submissions cannot both succeed —
 * the second matches no row.
 */
export async function activateEmployee(token: string, password: string): Promise<{ employeeUserId: string; tenantId: string }> {
  const refuse = (): never => {
    // One message for unknown, expired and already-used. Distinguishing them
    // tells a token-guesser which guesses were close.
    throw new AppError(400, "Invalid link", "This activation link is invalid or has expired. Ask for a new one.");
  };

  if (!token) refuse();

  const row = await prisma.employeeUser.findUnique({
    where: { activationTokenHash: hashToken(token) },
    select: { id: true, tenantId: true, activationExpiresAt: true },
  });
  if (!row || !row.activationExpiresAt || row.activationExpiresAt.getTime() <= Date.now()) refuse();

  const passwordHash = await hashPassword(password);
  const { count } = await prisma.employeeUser.updateMany({
    // The token hash is part of the WHERE, so the row can only be claimed once.
    where: { id: row!.id, activationTokenHash: hashToken(token) },
    data: {
      passwordHash,
      activatedAt: new Date(),
      activationTokenHash: null,
      activationExpiresAt: null,
    },
  });
  if (count === 0) refuse(); // lost the race against a concurrent activation

  logger.info({ employeeUserId: row!.id }, "employee.activate.success"); // never the token
  track("portal_activated", { tenantId: row!.tenantId, userId: row!.id });
  return { employeeUserId: row!.id, tenantId: row!.tenantId };
}

/**
 * Email an employee their activation link. Never throws — a delivery failure
 * returns false so the caller can report it without losing the invitation that
 * was already created.
 */
export async function emailEmployeeActivation(args: {
  tenantId: string;
  employeeId: string;
  employeeName: string;
  employeeEmail: string;
  employerName: string;
}): Promise<boolean> {
  try {
    const token = await inviteEmployee(args.tenantId, args.employeeId);
    await getEmailProvider().send(
      buildEmployeeActivationEmail({
        to: args.employeeEmail,
        employerName: args.employerName,
        employeeName: args.employeeName,
        activationUrl: buildActivationUrl(token),
      }),
    );
    return true;
  } catch (err) {
    if (err instanceof AppError) throw err; // 404/409 are the caller's to report
    logger.warn({ err, employeeId: args.employeeId }, "employee activation email send failed");
    return false;
  }
}
