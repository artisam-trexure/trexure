import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createHash } from "node:crypto";

// Keep mail offline and capture what would have been sent.
const sent: { to: string; subject: string; text: string }[] = [];
vi.mock("@/lib/email/provider", () => ({
  getEmailProvider: () => ({
    name: "test",
    async send(msg: { to: string; subject: string; text: string }) {
      sent.push(msg);
      return { id: `test-${sent.length}` };
    },
  }),
}));

import { prisma } from "@/lib/db";
import {
  createInvitation,
  authorizeInvitation,
  acceptInvitation,
  revokeInvitation,
} from "@/lib/team/invitation";

let tenantId: string;
let otherTenantId: string;
let adminId: string;

/** The token only ever exists in the email — recover it the way an invitee would. */
function tokenFromLastEmail(): string {
  const url = sent[sent.length - 1]!.text.match(/https?:\/\/\S+/)![0];
  return new URL(url).searchParams.get("t")!;
}

const invite = (email: string, role: "ADMIN" | "FINANCE" | "HR" | "VIEWER" = "FINANCE") =>
  createInvitation({
    tenantId,
    tenantName: "Acme",
    email,
    role,
    invitedByUserId: adminId,
    inviterName: "admin",
  });

beforeAll(async () => {
  const t = await prisma.tenant.create({ data: { name: `inv-A-${Date.now()}` } });
  const o = await prisma.tenant.create({ data: { name: `inv-B-${Date.now()}` } });
  tenantId = t.id;
  otherTenantId = o.id;
  const admin = await prisma.user.create({
    data: { tenantId, username: `inv-admin-${Date.now()}`, passwordHash: "x", role: "ADMIN" },
  });
  adminId = admin.id;
});

afterAll(async () => {
  await prisma.invitation.deleteMany({ where: { tenantId: { in: [tenantId, otherTenantId] } } });
  await prisma.session.deleteMany({ where: { user: { tenantId: { in: [tenantId, otherTenantId] } } } });
  await prisma.user.deleteMany({ where: { tenantId: { in: [tenantId, otherTenantId] } } });
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantId, otherTenantId] } } });
  await prisma.$disconnect();
});

describe("team invitations (#227)", () => {
  it("stores only the sha256 of the token — the raw token is never persisted", async () => {
    const { invite: row, delivered } = await invite("hash@acme.test");
    expect(delivered).toBe(true);

    const token = tokenFromLastEmail();
    const stored = await prisma.invitation.findUnique({
      where: { id: row.id },
      select: { tokenHash: true },
    });
    expect(stored!.tokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(stored!.tokenHash).not.toBe(token);

    // Nothing in the row is the credential itself.
    const raw = JSON.stringify(await prisma.invitation.findUnique({ where: { id: row.id } }));
    expect(raw).not.toContain(token);
  });

  it("accepting puts the new user on the SAME tenant — never a new one", async () => {
    const tenantsBefore = await prisma.tenant.count();

    await invite("join@acme.test", "HR");
    const accepted = await acceptInvitation({
      token: tokenFromLastEmail(),
      username: `joiner-${Date.now()}`,
      password: "correct-horse-battery",
    });

    expect(accepted.tenantId).toBe(tenantId);
    expect(accepted.role).toBe("HR");
    expect(await prisma.tenant.count()).toBe(tenantsBefore);

    const user = await prisma.user.findUnique({
      where: { id: accepted.userId },
      select: { tenantId: true, role: true, isPlatformAdmin: true },
    });
    expect(user).toMatchObject({ tenantId, role: "HR" });
    // An invitation can never hand out the cross-tenant operator boundary.
    expect(user!.isPlatformAdmin).toBe(false);
  });

  it("a token works exactly once", async () => {
    await invite("once@acme.test");
    const token = tokenFromLastEmail();

    await acceptInvitation({ token, username: `once-${Date.now()}`, password: "correct-horse-battery" });
    await expect(
      acceptInvitation({ token, username: `once2-${Date.now()}`, password: "correct-horse-battery" }),
    ).rejects.toMatchObject({ status: 401 });
  });

  it("an expired invitation authorizes nothing", async () => {
    const { invite: row } = await invite("stale@acme.test");
    const token = tokenFromLastEmail();
    await prisma.invitation.update({
      where: { id: row.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    expect(await authorizeInvitation(token)).toBeNull();
    await expect(
      acceptInvitation({ token, username: `stale-${Date.now()}`, password: "correct-horse-battery" }),
    ).rejects.toMatchObject({ status: 401 });
  });

  it("revoking kills the link, and re-inviting supersedes the old token", async () => {
    const { invite: first } = await invite("rotate@acme.test");
    const firstToken = tokenFromLastEmail();

    expect(await revokeInvitation(tenantId, first.id)).toBe(true);
    expect(await authorizeInvitation(firstToken)).toBeNull();

    await invite("rotate@acme.test");
    const secondToken = tokenFromLastEmail();
    expect(await authorizeInvitation(secondToken)).not.toBeNull();

    // Re-inviting the same address rotates: the previous link stops working.
    await invite("rotate@acme.test");
    expect(await authorizeInvitation(secondToken)).toBeNull();
    expect(await authorizeInvitation(tokenFromLastEmail())).not.toBeNull();
  });

  it("a revoke from another tenant cannot touch this tenant's invitation", async () => {
    const { invite: row } = await invite("cross@acme.test");
    expect(await revokeInvitation(otherTenantId, row.id)).toBe(false);

    const still = await prisma.invitation.findUnique({ where: { id: row.id }, select: { revokedAt: true } });
    expect(still!.revokedAt).toBeNull();
  });

  it("an unknown token authorizes nothing", async () => {
    expect(await authorizeInvitation("not-a-real-token")).toBeNull();
    expect(await authorizeInvitation("")).toBeNull();
  });
});
