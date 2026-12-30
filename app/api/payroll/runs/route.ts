import "server-only";

import { NextResponse } from "next/server";

import { requireSession } from "@/lib/auth/session";
import { requireRole, FINANCE_ROLES } from "@/lib/auth/roles";
import { assertCsrf } from "@/lib/auth/csrf";
import { previewRun, listRuns } from "@/lib/payroll/run/lifecycle";
import { previewRunSchema } from "@/lib/validation/payroll-run";
import { recordAudit } from "@/lib/audit/log";
import { problem } from "@/lib/http/problem";
import { problemFromError } from "@/lib/http/respond";
import { track } from "@/lib/analytics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const clientIp = (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;

/** Every run for the tenant, newest period first. */
export async function GET(): Promise<Response> {
  try {
    const session = requireRole(await requireSession(), FINANCE_ROLES);
    return NextResponse.json({ runs: await listRuns(session.tenantId) }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return problemFromError(e);
  }
}

/**
 * Preview a payroll run (#232) — computes every eligible employee's payslip and
 * persists it as a DRAFT. Nothing leaves the system at this stage; recomputing
 * a DRAFT replaces its lines.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    const session = requireRole(await requireSession(), FINANCE_ROLES);
    assertCsrf(req);

    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      return problem(400, "Bad Request", "Request body must be valid JSON.");
    }

    const parsed = previewRunSchema.safeParse(raw);
    if (!parsed.success) return problem(400, "Bad Request", "Invalid payroll run payload.");
    const { runId, ...period } = parsed.data;

    const run = await previewRun(session.tenantId, session.id, period, runId);

    await recordAudit({
      action: "payroll.run.preview",
      tenantId: session.tenantId,
      userId: session.id,
      target: run.id,
      metadata: { lines: run.lines.length, netPhp: run.totals.netPhp },
      ip: clientIp(req),
    });

    if (!runId) track("payroll_run_created", req, { tenantId: session.tenantId, userId: session.id });
    return NextResponse.json({ run }, { status: runId ? 200 : 201 });
  } catch (e) {
    return problemFromError(e);
  }
}
