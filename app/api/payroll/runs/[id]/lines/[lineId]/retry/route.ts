import "server-only";

import { NextResponse } from "next/server";

import { requireSession } from "@/lib/auth/session";
import { requireRole, FINANCE_ROLES } from "@/lib/auth/roles";
import { assertCsrf } from "@/lib/auth/csrf";
import { retryLine } from "@/lib/payroll/run/lifecycle";
import { recordAudit } from "@/lib/audit/log";
import { env } from "@/lib/env";
import { problem } from "@/lib/http/problem";
import { problemFromError } from "@/lib/http/respond";

export const runtime = "nodejs"; // pool payout (Stellar/ZK)
export const dynamic = "force-dynamic";

/**
 * Retry one failed payroll line (#232).
 *
 * FAILED lines with no payment only — a line that already moved money is not
 * retryable, which `retryLine` enforces rather than trusting the caller.
 */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string; lineId: string }> },
): Promise<Response> {
  try {
    const session = requireRole(await requireSession(), FINANCE_ROLES);
    assertCsrf(req);
    if (!env.ENABLE_POOL_RAIL) {
      return problem(503, "Payout rail disabled", "The pool payout rail is disabled; payroll cannot be executed here.");
    }
    const { id, lineId } = await ctx.params;

    const run = await retryLine(session.tenantId, id, lineId);

    await recordAudit({
      action: "payroll.run.line.retry",
      tenantId: session.tenantId,
      userId: session.id,
      target: lineId,
      metadata: { runId: id, status: run.status },
      ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
    });

    return NextResponse.json({ run });
  } catch (e) {
    return problemFromError(e);
  }
}
