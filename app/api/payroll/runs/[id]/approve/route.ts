import "server-only";

import { NextResponse } from "next/server";

import { requireSession } from "@/lib/auth/session";
import { requireRole, FINANCE_ROLES } from "@/lib/auth/roles";
import { assertCsrf } from "@/lib/auth/csrf";
import { approveRun } from "@/lib/payroll/run/lifecycle";
import { recordAudit } from "@/lib/audit/log";
import { problemFromError } from "@/lib/http/respond";
import { track } from "@/lib/analytics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Approve a payroll run (#232).
 *
 * FINANCE or ADMIN only, and **maker-checker**: `approveRun` refuses when the
 * approver is the creator. HR manages people; moving the company's money needs
 * a second pair of eyes that belongs to finance.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const session = requireRole(await requireSession(), FINANCE_ROLES);
    assertCsrf(req);
    const { id } = await ctx.params;

    const run = await approveRun(session.tenantId, session.id, id);

    await recordAudit({
      action: "payroll.run.approve",
      tenantId: session.tenantId,
      userId: session.id,
      target: run.id,
      metadata: { createdBy: run.createdByUserId, netPhp: run.totals.netPhp },
      ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
    });

    track("payroll_run_approved", req, { tenantId: session.tenantId, userId: session.id });
    return NextResponse.json({ run });
  } catch (e) {
    return problemFromError(e);
  }
}
