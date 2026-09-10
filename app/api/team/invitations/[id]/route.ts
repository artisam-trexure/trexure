import { NextResponse } from "next/server";

import { requireSession } from "@/lib/auth/session";
import { requireRole, TEAM_ROLES } from "@/lib/auth/roles";
import { assertCsrf } from "@/lib/auth/csrf";
import { recordAudit } from "@/lib/audit/log";
import { problem } from "@/lib/http/problem";
import { problemFromError } from "@/lib/http/respond";
import { revokeInvitation } from "@/lib/team/invitation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Revoke a pending invitation (#227). ADMIN only; scoped to the caller's tenant. */
export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = requireRole(await requireSession(), TEAM_ROLES);
    assertCsrf(req);

    const { id } = await ctx.params;
    const revoked = await revokeInvitation(user.tenantId, id);
    if (!revoked) {
      // Same response whether it belongs to another tenant or doesn't exist —
      // a revoke must not confirm that some other workspace's invite id is real.
      return problem(404, "Not Found", "No pending invitation with that id.");
    }

    await recordAudit({
      action: "team.invitation.revoke",
      tenantId: user.tenantId,
      userId: user.id,
      target: id,
    });

    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (e) {
    return problemFromError(e);
  }
}
