import { NextResponse } from "next/server";

import { requireSession } from "@/lib/auth/session";
import { requireRole, TEAM_ROLES } from "@/lib/auth/roles";
import { assertCsrf } from "@/lib/auth/csrf";
import { prisma } from "@/lib/db";
import { recordAudit } from "@/lib/audit/log";
import { problem } from "@/lib/http/problem";
import { problemFromError } from "@/lib/http/respond";
import { updateMemberSchema } from "@/lib/validation/team";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Change a member's role, or deactivate/reactivate them (#227). ADMIN only.
 *
 * Two invariants the workspace can't be talked out of:
 * - You cannot change or deactivate **yourself** — that's how an ADMIN locks
 *   themselves out, and it's also the shape of a privilege-escalation trick.
 * - The workspace must keep at least one active ADMIN.
 *
 * `isPlatformAdmin` is never readable or writable here: it is the cross-tenant
 * operator boundary, not a tenant role.
 */
export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = requireRole(await requireSession(), TEAM_ROLES);
    assertCsrf(req);

    const { id } = await ctx.params;
    if (id === user.id) {
      return problem(409, "Cannot modify yourself", "Ask another admin to change your own role or access.");
    }

    const input = updateMemberSchema.parse(await req.json());

    const member = await prisma.user.findFirst({
      where: { id, tenantId: user.tenantId },
      select: { id: true, role: true, deactivatedAt: true },
    });
    if (!member) {
      return problem(404, "Not Found", "No such member in this workspace.");
    }

    // Reactivating never removes an admin, so it can't trip this guard.
    const losesAdmin =
      member.role === "ADMIN" && (input.deactivate === true || (input.role !== undefined && input.role !== "ADMIN"));
    if (losesAdmin) {
      const otherAdmins = await prisma.user.count({
        where: { tenantId: user.tenantId, role: "ADMIN", deactivatedAt: null, id: { not: member.id } },
      });
      if (otherAdmins === 0) {
        return problem(409, "Last admin", "A workspace must keep at least one active admin.");
      }
    }

    const data: { role?: typeof member.role; deactivatedAt?: Date | null } = {};
    if (input.role !== undefined) data.role = input.role;
    if (input.deactivate !== undefined) data.deactivatedAt = input.deactivate ? new Date() : null;

    const updated = await prisma.user.update({
      where: { id: member.id },
      data,
      select: { id: true, username: true, role: true, deactivatedAt: true },
    });

    // Deactivating must take effect now, not at the next session expiry.
    if (input.deactivate === true) {
      await prisma.session.deleteMany({ where: { userId: member.id } });
    }

    await recordAudit({
      action:
        input.deactivate === true
          ? "team.member.deactivate"
          : input.deactivate === false
            ? "team.member.reactivate"
            : "team.member.role",
      tenantId: user.tenantId,
      userId: user.id,
      target: member.id,
      metadata: { role: updated.role },
    });

    return NextResponse.json(
      {
        id: updated.id,
        username: updated.username,
        role: updated.role,
        deactivatedAt: updated.deactivatedAt ? updated.deactivatedAt.toISOString() : null,
      },
      { status: 200 },
    );
  } catch (e) {
    return problemFromError(e);
  }
}
