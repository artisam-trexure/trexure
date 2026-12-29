import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth/session";
import { requireRole, SETTINGS_ROLES } from "@/lib/auth/roles";
import { assertCsrf } from "@/lib/auth/csrf";
import { forTenant, prisma } from "@/lib/db";
import { problemFromError } from "@/lib/http/respond";
import { AppError } from "@/lib/http/problem";

export const dynamic = "force-dynamic";

/** Delete a webhook endpoint (tenant-scoped). */
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = requireRole(await requireSession(), SETTINGS_ROLES);
    assertCsrf(req);
    const { id } = await params;

    const db = forTenant(user.tenantId);
    // findFirst (not findUnique) so the tenant extension can inject tenantId.
    const existing = await db.webhookEndpoint.findFirst({ where: { id } });
    if (!existing) throw new AppError(404, "Not found", "No such webhook endpoint.");

    await db.webhookEndpoint.delete({ where: { id } });
    await prisma.auditLog.create({
      data: { tenantId: user.tenantId, userId: user.id, action: "webhook.endpoint.delete", target: id },
    });

    return new NextResponse(null, { status: 204 });
  } catch (e) {
    return problemFromError(e);
  }
}
