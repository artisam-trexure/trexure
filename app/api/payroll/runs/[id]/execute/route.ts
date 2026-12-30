import "server-only";

import { NextResponse } from "next/server";

import { requireSession } from "@/lib/auth/session";
import { requireRole, FINANCE_ROLES } from "@/lib/auth/roles";
import { assertCsrf } from "@/lib/auth/csrf";
import { executeRun } from "@/lib/payroll/run/lifecycle";
import { recordAudit } from "@/lib/audit/log";
import { env } from "@/lib/env";
import { problem } from "@/lib/http/problem";
import { problemFromError } from "@/lib/http/respond";
import { track } from "@/lib/analytics";

export const runtime = "nodejs"; // pool payout (Stellar/ZK)
export const dynamic = "force-dynamic";

/**
 * Execute an approved payroll run (#232).
 *
 * Idempotent by construction: `executeRun` claims the run with a conditional
 * APPROVED → PROCESSING update, so a second call is refused rather than paying
 * everyone twice, and any line that already carries a `paymentId` is skipped
 * even if it is somehow reached again.
 *
 * One failing line does not abort the run — it lands FAILED with a reason and
 * is individually retryable, and the run finishes PARTIALLY_FAILED.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const session = requireRole(await requireSession(), FINANCE_ROLES);
    assertCsrf(req);
    if (!env.ENABLE_POOL_RAIL) {
      return problem(503, "Payout rail disabled", "The pool payout rail is disabled; payroll cannot be executed here.");
    }
    const { id } = await ctx.params;

    const { run, paid, failed } = await executeRun(session.tenantId, id);

    await recordAudit({
      action: "payroll.run.execute",
      tenantId: session.tenantId,
      userId: session.id,
      target: run.id,
      metadata: { paid, failed, status: run.status, batchId: run.batchId },
      ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
    });

    track("payroll_run_executed", req, { tenantId: session.tenantId, userId: session.id });
    return NextResponse.json({ run, paid, failed });
  } catch (e) {
    return problemFromError(e);
  }
}
