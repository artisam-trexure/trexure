import "server-only";

import { NextResponse } from "next/server";

import { assertCsrf } from "@/lib/auth/csrf";
import { rateLimit } from "@/lib/auth/rate-limit";
import { requireEmployeeSession } from "@/lib/employee/session";
import { portalEligibility, requestPortalAdvance } from "@/lib/employee/advances";
import { advanceRequestInput } from "@/lib/hr/advances";
import { recordAudit } from "@/lib/audit/log";
import { problem } from "@/lib/http/problem";
import { problemFromError } from "@/lib/http/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The HR route's own schema, minus the `employeeId` this door takes from the
 * session. Derived rather than re-declared: a second definition drifted once
 * already, and the weaker one accepted a negative amount that inflated the
 * employee's earned-wage cap.
 */
const requestSchema = advanceRequestInput.pick({ amount: true }).strict();

/** What this employee can request right now, and the fee it would carry. */
export async function GET(): Promise<Response> {
  try {
    const session = await requireEmployeeSession();
    return NextResponse.json(
      { eligibility: await portalEligibility(session) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return problemFromError(e);
  }
}

/**
 * Request a salary advance (#249).
 *
 * The employee is the session's, never the body's — there is no `employeeId`
 * field to send. Approval stays on the employer's side: this files a request,
 * or lets the tenant's own auto-approve threshold decide, exactly as the
 * HR-side route does.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    const session = await requireEmployeeSession();
    assertCsrf(req);

    // Per employee rather than per IP: this writes a row and runs a
    // transaction, and the caller is already authenticated, so the account is
    // the meaningful subject.
    const limit = await rateLimit(`employee-advance:${session.employeeId}`, { limit: 10, windowSec: 300 });
    if (!limit.allowed) {
      const res = problem(429, "Too Many Requests", "Too many advance requests. Try again later.");
      res.headers.set("Retry-After", String(limit.retryAfterSec));
      return res;
    }

    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      return problem(400, "Bad Request", "Request body must be valid JSON.");
    }

    const parsed = requestSchema.safeParse(raw);
    if (!parsed.success) {
      return problem(400, "Bad Request", parsed.error.issues.map((i) => i.message).join("; "));
    }

    const advance = await requestPortalAdvance(session, parsed.data.amount);

    await recordAudit({
      action: "employee.advance.request",
      tenantId: session.tenantId,
      userId: null, // the employee asked; there is no tenant User behind it
      target: advance.id,
      metadata: { employeeId: session.employeeId, status: advance.status },
    });

    return NextResponse.json({ advance }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return problemFromError(e);
  }
}
