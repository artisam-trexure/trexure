import "server-only";

import { NextResponse } from "next/server";

import { requireSession } from "@/lib/auth/session";
import { requireRole, HR_ROLES } from "@/lib/auth/roles";
import { assertCsrf } from "@/lib/auth/csrf";
import { prisma, forTenant } from "@/lib/db";
import { emailEmployeeActivation } from "@/lib/employee/activation";
import { recordAudit } from "@/lib/audit/log";
import { problem } from "@/lib/http/problem";
import { problemFromError } from "@/lib/http/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Invite an employee to the pay portal (#233) — the employer side of activation.
 *
 * HR (and ADMIN) only: handing someone a login to their own pay records is a
 * people action, not a money one. The employee is read through `forTenant`, so
 * an id belonging to another workspace is a 404 rather than an invitation.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const session = requireRole(await requireSession(), HR_ROLES);
    assertCsrf(req);

    const { id } = await ctx.params;
    const employee = await forTenant(session.tenantId).employee.findFirst({
      where: { id },
      select: { id: true, name: true, email: true },
    });
    if (!employee) return problem(404, "Not found", "Employee not found");

    const tenant = await prisma.tenant.findUnique({
      where: { id: session.tenantId },
      select: { name: true },
    });

    const sent = await emailEmployeeActivation({
      tenantId: session.tenantId,
      employeeId: employee.id,
      employeeName: employee.name,
      employeeEmail: employee.email,
      employerName: tenant?.name ?? "Your employer",
    });

    await recordAudit({
      tenantId: session.tenantId,
      userId: session.id,
      action: "employee.portal.invite",
      target: employee.id,
    });

    // `sent: false` means the invitation exists but the email did not go out —
    // the caller can offer a resend rather than being told it worked.
    return NextResponse.json({ ok: true, sent });
  } catch (e) {
    return problemFromError(e);
  }
}
