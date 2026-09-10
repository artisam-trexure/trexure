import "server-only";

import { prisma } from "@/lib/db";

/** Members + pending invites for a workspace. Never leaks token material. */
export async function getTeamView(tenantId: string) {
  const [members, invites] = await Promise.all([
    prisma.user.findMany({
      where: { tenantId },
      orderBy: { createdAt: "asc" },
      select: { id: true, username: true, role: true, deactivatedAt: true, createdAt: true },
    }),
    prisma.invitation.findMany({
      where: { tenantId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
      select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
    }),
  ]);
  return { members, invites };
}
