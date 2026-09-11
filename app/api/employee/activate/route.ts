import { NextResponse } from "next/server";

import { rateLimit } from "@/lib/auth/rate-limit";
import { assertSameSiteForSessionMint } from "@/lib/auth/csrf";
import { recordAudit } from "@/lib/audit/log";
import { activateEmployee } from "@/lib/employee/activation";
import { createEmployeeSession } from "@/lib/employee/session";
import { employeeActivateSchema } from "@/lib/validation/employee-auth";
import { problem } from "@/lib/http/problem";
import { problemFromError } from "@/lib/http/respond";

export const runtime = "nodejs";

/**
 * Set the password behind an activation token (#233), then sign the employee in.
 *
 * Throttled per IP: the token is a 256-bit bearer secret, so guessing is not the
 * threat, but an unauthenticated endpoint that runs argon2 is worth a limit on
 * its own.
 *
 * The token is a body credential, so the double-submit CSRF token does not
 * apply — but this endpoint mints an employee session, so a cross-site POST is
 * refused outright (login-CSRF, #237).
 */
export async function POST(req: Request): Promise<Response> {
  try {
    assertSameSiteForSessionMint(req);
  } catch (e) {
    return problemFromError(e);
  }
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";

  const limit = await rateLimit(`employee-activate:ip:${ip}`, { limit: 10, windowSec: 300 });
  if (!limit.allowed) {
    const res = problem(429, "Too Many Requests", "Too many attempts. Try again later.");
    res.headers.set("Retry-After", String(limit.retryAfterSec));
    return res;
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return problem(400, "Bad Request", "Request body must be valid JSON.");
  }

  const parsed = employeeActivateSchema.safeParse(raw);
  if (!parsed.success) {
    return problem(400, "Bad Request", "Password must be at least 12 characters.");
  }

  try {
    const { employeeUserId, tenantId } = await activateEmployee(parsed.data.token, parsed.data.password);
    await createEmployeeSession(employeeUserId, tenantId, ip, req.headers.get("user-agent") ?? undefined);
    // Best-effort: the password is already set and the session already issued,
    // so a failed audit write must not report the activation as having failed.
    await recordAudit({ tenantId, action: "employee.activate", target: employeeUserId, ip });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return problemFromError(e);
  }
}
