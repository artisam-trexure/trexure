import { NextResponse } from "next/server";

import { rateLimit } from "@/lib/auth/rate-limit";
import { assertSameSiteForSessionMint } from "@/lib/auth/csrf";
import { recordAudit } from "@/lib/audit/log";
import { verifyEmployeeCredentials } from "@/lib/employee/auth";
import { createEmployeeSession } from "@/lib/employee/session";
import { employeeLoginSchema } from "@/lib/validation/employee-auth";
import { problem } from "@/lib/http/problem";
import { problemFromError } from "@/lib/http/respond";
import { logger } from "@/lib/log";

export const runtime = "nodejs";

/**
 * Employee-portal login (#233).
 *
 * Deliberately the same shape as `/api/auth/login`: throttled per IP and per
 * account, an argon2 verify against a dummy hash when the account is unknown so
 * the timing does not leak existence, and one byte-identical 401 for every
 * failure — unknown email, wrong password, not yet activated, terminated.
 *
 * A tenant `User` session grants nothing here and vice versa; the two never
 * share a cookie (see `lib/employee/cookie.ts`).
 *
 * Cross-site POSTs are refused before anything else: this endpoint mints a
 * session, so it must not be reachable from an attacker's page (login-CSRF, #237).
 */
export async function POST(req: Request): Promise<Response> {
  try {
    assertSameSiteForSessionMint(req);
  } catch (e) {
    return problemFromError(e);
  }
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return problem(400, "Bad Request", "Request body must be valid JSON.");
  }

  const parsed = employeeLoginSchema.safeParse(raw);
  if (!parsed.success) {
    return problem(400, "Bad Request", "Invalid login payload.");
  }
  const { email, password } = parsed.data;

  const [ipLimit, accountLimit] = await Promise.all([
    rateLimit(`employee-login:ip:${ip}`, { limit: 10, windowSec: 300 }),
    rateLimit(`employee-login:account:${email}`, { limit: 5, windowSec: 300 }),
  ]);
  if (!ipLimit.allowed || !accountLimit.allowed) {
    const res = problem(429, "Too Many Requests", "Too many login attempts. Try again later.");
    res.headers.set("Retry-After", String(Math.max(ipLimit.retryAfterSec, accountLimit.retryAfterSec)));
    return res;
  }

  const matched = await verifyEmployeeCredentials(email, password);
  if (!matched) {
    logger.warn({ ip }, "employee.login.failed"); // never the email or password
    return problem(401, "Unauthorized", "Invalid email or password.");
  }

  await createEmployeeSession(
    matched.employeeUserId,
    matched.tenantId,
    ip,
    req.headers.get("user-agent") ?? undefined,
  );
  // `recordAudit`, not a bare create: this runs AFTER the session cookie is
  // set, so a failed audit write would otherwise turn a successful login into a
  // 500 with a live session already in the database.
  await recordAudit({
    tenantId: matched.tenantId,
    action: "employee.login",
    target: matched.employeeId,
    ip,
  });
  logger.info({ employeeUserId: matched.employeeUserId, ip }, "employee.login.success");

  return NextResponse.json({ ok: true });
}
