import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/log";
import { AppError } from "@/lib/http/problem";
import { hashPassword } from "@/lib/auth/password";
import { getEmailProvider } from "@/lib/email/provider";
import { buildInvitationEmail } from "@/lib/email/templates";
import { Prisma, type Role } from "@/lib/generated/prisma/client";

/**
 * Team invitations (#227) — how a colleague joins an EXISTING workspace.
 *
 * Self-signup (`provisionTenant`) always creates a NEW tenant + ADMIN, and that
 * stays true: this path never calls it. Accepting an invite creates a `User` on
 * the tenant the invite was minted for, and on no other.
 *
 * The emailed token is the credential. We persist only its sha256 (the shape
 * already proven by `lib/receiver/claim-link.ts`), so a database read alone
 * cannot redeem an invite. Redemption is single-use (`acceptedAt`), expiring,
 * and revocable.
 */

const INVITE_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

/** Per-tenant invite throttle — inviting sends mail to a third party. */
export const INVITE_RATE_LIMIT = { limit: 20, windowSec: 3600 } as const;
export const inviteRateLimitKey = (tenantId: string): string => `team:invite:${tenantId}`;
/** Per-IP accept throttle so tokens can't be ground out. */
export const ACCEPT_RATE_LIMIT = { limit: 10, windowSec: 600 } as const;
export const acceptRateLimitKey = (ip: string): string => `team:invite:accept:${ip}`;

const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

/** `${APP_URL}/invite?t=<token>` — the CTA target in the email. */
export function buildInviteUrl(token: string): string {
  return `${env.APP_URL.replace(/\/$/, "")}/invite?t=${token}`;
}

export type PendingInvite = {
  id: string;
  email: string;
  role: Role;
  expiresAt: Date;
  createdAt: Date;
  invitedByUserId: string;
};

/**
 * Mint an invitation and email it. Returns the row plus whether delivery
 * succeeded — a mail failure does NOT roll the invite back (the ADMIN can
 * re-send), but it is reported so the UI can say so.
 *
 * Re-inviting the same address supersedes the outstanding invite: the new token
 * replaces the old one, which stops working. That's the safer default.
 */
export async function createInvitation(args: {
  tenantId: string;
  tenantName: string;
  email: string;
  role: Role;
  invitedByUserId: string;
  inviterName: string;
}): Promise<{ invite: PendingInvite; delivered: boolean }> {
  const email = args.email.trim().toLowerCase();

  await prisma.invitation.updateMany({
    where: { tenantId: args.tenantId, email, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  const token = randomBytes(32).toString("base64url");
  const invite = await prisma.invitation.create({
    data: {
      tenantId: args.tenantId,
      email,
      role: args.role,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      invitedByUserId: args.invitedByUserId,
    },
    select: { id: true, email: true, role: true, expiresAt: true, createdAt: true, invitedByUserId: true },
  });

  let delivered = false;
  try {
    await getEmailProvider().send(
      buildInvitationEmail({
        to: email,
        workspaceName: args.tenantName,
        inviterName: args.inviterName,
        role: args.role,
        inviteUrl: buildInviteUrl(token),
      }),
    );
    delivered = true;
  } catch (err) {
    logger.warn({ err, tenantId: args.tenantId }, "invitation email send failed");
  }

  return { invite, delivered };
}

export type InvitationGrant = {
  invitationId: string;
  tenantId: string;
  tenantName: string;
  email: string;
  role: Role;
};

/**
 * Resolve a raw token to the invite it authorizes, or null when it is unknown,
 * expired, revoked, or already redeemed. Read-only — safe for the landing page
 * to call before rendering the accept form.
 */
export async function authorizeInvitation(token: string): Promise<InvitationGrant | null> {
  if (!token) return null;
  const invite = await prisma.invitation.findUnique({
    where: { tokenHash: hashToken(token) },
    select: {
      id: true,
      tenantId: true,
      email: true,
      role: true,
      expiresAt: true,
      acceptedAt: true,
      revokedAt: true,
      tenant: { select: { name: true } },
    },
  });
  if (!invite) return null;
  if (invite.acceptedAt || invite.revokedAt) return null;
  if (invite.expiresAt.getTime() <= Date.now()) return null;

  return {
    invitationId: invite.id,
    tenantId: invite.tenantId,
    tenantName: invite.tenant.name,
    email: invite.email,
    role: invite.role,
  };
}

export type AcceptedInvitation = { userId: string; tenantId: string; role: Role };

/**
 * Redeem an invite: create a `User` on the invite's EXISTING tenant. Never calls
 * `provisionTenant` — an invite must never mint a workspace, and never grants
 * `isPlatformAdmin`.
 *
 * Single-use is enforced inside the transaction by claiming the row with a
 * conditional update (`acceptedAt: null`), so two concurrent redemptions of one
 * token can only ever produce one user.
 */
export async function acceptInvitation(args: {
  token: string;
  username: string;
  password: string;
}): Promise<AcceptedInvitation> {
  const grant = await authorizeInvitation(args.token);
  if (!grant) {
    throw new AppError(401, "Invalid invitation", "This invitation link is invalid, expired, or already used.");
  }

  const passwordHash = await hashPassword(args.password);

  try {
    return await prisma.$transaction(async (tx) => {
      const claimed = await tx.invitation.updateMany({
        where: { id: grant.invitationId, acceptedAt: null, revokedAt: null },
        data: { acceptedAt: new Date() },
      });
      if (claimed.count !== 1) {
        throw new AppError(409, "Invitation already used", "This invitation has already been accepted.");
      }

      const user = await tx.user.create({
        data: {
          tenantId: grant.tenantId, // the EXISTING tenant — never a new one
          username: args.username,
          passwordHash,
          role: grant.role,
        },
        select: { id: true },
      });

      await tx.invitation.update({
        where: { id: grant.invitationId },
        data: { acceptedUserId: user.id },
      });

      return { userId: user.id, tenantId: grant.tenantId, role: grant.role };
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new AppError(409, "Username unavailable", "That username is already taken.");
    }
    throw err;
  }
}

/** Revoke a pending invite. Tenant-scoped by the caller's `db`. */
export async function revokeInvitation(tenantId: string, invitationId: string): Promise<boolean> {
  const res = await prisma.invitation.updateMany({
    where: { id: invitationId, tenantId, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return res.count === 1;
}
