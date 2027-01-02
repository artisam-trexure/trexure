import { NextResponse } from "next/server";

import { requireSession } from "@/lib/auth/session";
import { requireRole, TEAM_ROLES } from "@/lib/auth/roles";
import { assertCsrf } from "@/lib/auth/csrf";
import { enforceRateLimit } from "@/lib/auth/rate-limit";
import { prisma } from "@/lib/db";
import { recordAudit } from "@/lib/audit/log";
import { problemFromError } from "@/lib/http/respond";
import { createInvitationSchema } from "@/lib/validation/team";
import { createInvitation, INVITE_RATE_LIMIT, inviteRateLimitKey } from "@/lib/team/invitation";
import { track } from "@/lib/analytics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Invite a colleague to THIS workspace (#227). ADMIN only, CSRF-gated, and
 * throttled per tenant because it sends mail to a third party.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    const user = requireRole(await requireSession(), TEAM_ROLES);
    assertCsrf(req);

    const limited = await enforceRateLimit(inviteRateLimitKey(user.tenantId), INVITE_RATE_LIMIT);
    if (limited) return limited;

    const input = createInvitationSchema.parse(await req.json());

    const tenant = await prisma.tenant.findUnique({
      where: { id: user.tenantId },
      select: { name: true },
    });

    const { invite, delivered } = await createInvitation({
      tenantId: user.tenantId,
      tenantName: tenant?.name ?? "",
      email: input.email,
      role: input.role,
      invitedByUserId: user.id,
      inviterName: user.username,
    });

    await recordAudit({
      action: "team.invitation.create",
      tenantId: user.tenantId,
      userId: user.id,
      target: invite.id,
      metadata: { role: invite.role, delivered },
    });

    // The token is NOT returned — it exists only in the email.
    track("teammate_invited", req, { tenantId: user.tenantId, userId: user.id });
    return NextResponse.json(
      {
        id: invite.id,
        email: invite.email,
        role: invite.role,
        expiresAt: invite.expiresAt.toISOString(),
        createdAt: invite.createdAt.toISOString(),
        delivered,
      },
      { status: 201 },
    );
  } catch (e) {
    return problemFromError(e);
  }
}
