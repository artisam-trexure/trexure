import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// requireSession resolves to a Tenant-A admin without touching cookies/DB sessions.
const SESSION_USER = { id: "iso-user-a", username: "iso-a", role: "ADMIN", tenantId: "" } as {
  id: string; username: string; role: "ADMIN" | "VIEWER"; tenantId: string;
};
vi.mock("@/lib/auth/session", () => ({
  requireSession: async () => SESSION_USER,
}));

import { prisma, forTenant } from "@/lib/db";
import { listAuditEntries } from "@/lib/audit/feed";
import { requireSession } from "@/lib/auth/session";

let tenantA: string;
let tenantB: string;

beforeAll(async () => {
  const a = await prisma.tenant.create({ data: { name: `iso-A-${Date.now()}` } });
  const b = await prisma.tenant.create({ data: { name: `iso-B-${Date.now()}` } });
  tenantA = a.id;
  tenantB = b.id;
  SESSION_USER.tenantId = tenantA;

  // One payment per tenant (base client sets tenantId explicitly).
  await prisma.payment.create({
    data: {
      tenantId: tenantA, intentId: `intent-A-${Date.now()}`, sourceAsset: "USDC",
      sourceAmount: "100.00", targetCurrency: "PHP", corridorFrom: "USD", corridorTo: "PHP",
      recipientRef: "ref-a",
    },
  });
  await prisma.payment.create({
    data: {
      tenantId: tenantB, intentId: `intent-B-${Date.now()}`, sourceAsset: "USDC",
      sourceAmount: "200.00", targetCurrency: "PHP", corridorFrom: "USD", corridorTo: "PHP",
      recipientRef: "ref-b",
    },
  });

  // One admin + one pending invitation per tenant (#227), and one payroll run
  // with a line per tenant (#228).
  for (const [tenantId, tag] of [[tenantA, "A"], [tenantB, "B"]] as const) {
    const admin = await prisma.user.create({
      data: {
        tenantId,
        username: `iso-admin-${tag}-${Date.now()}`,
        passwordHash: "x",
        role: "ADMIN",
      },
    });
    await prisma.invitation.create({
      data: {
        tenantId,
        email: `invite-${tag.toLowerCase()}@iso.test`,
        role: "FINANCE",
        tokenHash: `iso-hash-${tag}-${Date.now()}`,
        expiresAt: new Date(Date.now() + 86_400_000),
        invitedByUserId: admin.id,
      },
    });
    // One audit entry per tenant (#226) — the activity feed's source.
    await prisma.auditLog.create({
      data: {
        tenantId,
        userId: admin.id,
        action: "apikey.create",
        target: `iso-key-${tag}`,
        metadata: { secretish: `ISO-SECRET-${tag}` },
      },
    });
    await prisma.payrollRun.create({
      data: {
        id: `iso-run-${tag}-${Date.now()}`,
        tenantId,
        periodStart: new Date("2026-10-01"),
        periodEnd: new Date("2026-10-31"),
        payDate: new Date("2026-11-05"),
        createdByUserId: `iso-user-${tag.toLowerCase()}`,
        lines: {
          create: {
            tenantId,
            employeeId: `iso-emp-${tag}`,
            grossPhp: "50000.00",
            deductionsPhp: "5000.00",
            netPhp: "45000.00",
          },
        },
      },
    });
    await prisma.payslip.create({
      data: {
        tenantId,
        employeeId: `iso-emp-${tag}`,
        periodStart: new Date("2026-10-01"),
        periodEnd: new Date("2026-10-31"),
        grossPhp: "50000.00",
        deductionsPhp: "5000.00",
        netPhp: "45000.00",
        employerCostPhp: "6000.00",
        lines: {
          create: { tenantId, kind: "EARNING", label: "Monthly basic", amountPhp: "50000.00" },
        },
      },
    });
    await prisma.statutoryLiability.create({
      data: {
        tenantId,
        period: "2026-10",
        kind: "SSS",
        amountPhp: "5280.00",
        heldAsset: "USDC",
        heldAmount: "90.25641026",
        fxRate: "58.50",
        fxAsOf: new Date("2026-10-31"),
      },
    });
  }
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
  await prisma.invitation.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
  await prisma.payrollRun.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
  await prisma.payslip.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
  await prisma.statutoryLiability.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
  await prisma.user.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
  await prisma.payment.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  await prisma.$disconnect();
});

describe("tenant isolation under a session context", () => {
  it("a Tenant-A session can only read Tenant-A payments via forTenant", async () => {
    const user = await requireSession();
    const db = forTenant(user.tenantId);
    const rows = await db.payment.findMany();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((p) => p.tenantId === tenantA)).toBe(true);
    expect(rows.some((p) => p.tenantId === tenantB)).toBe(false);
  });

  it("a Tenant-A session cannot fetch a Tenant-B payment by id", async () => {
    const user = await requireSession();
    const db = forTenant(user.tenantId);
    const bPayment = await prisma.payment.findFirst({ where: { tenantId: tenantB } });
    const leaked = await db.payment.findFirst({ where: { id: bPayment!.id } });
    expect(leaked).toBeNull();
  });

  it("a Tenant-A session can only see Tenant-A invitations", async () => {
    const user = await requireSession();
    const db = forTenant(user.tenantId);

    const invites = await db.invitation.findMany();
    expect(invites.length).toBe(1);
    expect(invites[0]!.tenantId).toBe(tenantA);
    expect(invites[0]!.email).toBe("invite-a@iso.test");
  });

  it("a Tenant-A session cannot fetch or revoke a Tenant-B invitation by id", async () => {
    const user = await requireSession();
    const db = forTenant(user.tenantId);
    const bInvite = await prisma.invitation.findFirst({ where: { tenantId: tenantB } });

    expect(await db.invitation.findFirst({ where: { id: bInvite!.id } })).toBeNull();

    const revoked = await db.invitation.updateMany({
      where: { id: bInvite!.id },
      data: { revokedAt: new Date() },
    });
    expect(revoked.count).toBe(0);

    const still = await prisma.invitation.findUnique({
      where: { id: bInvite!.id },
      select: { revokedAt: true },
    });
    expect(still!.revokedAt).toBeNull();
  });

  it("the activity feed shows only this tenant's audit entries (#226)", async () => {
    const user = await requireSession();
    const page = await listAuditEntries(user.tenantId, { limit: 50 });

    expect(page.items).toHaveLength(1);
    expect(page.items[0]!.target).toBe("iso-key-A");
    expect(page.items.some((e) => e.target === "iso-key-B")).toBe(false);
    // The metadata bag never reaches the projection, for either tenant.
    expect(JSON.stringify(page)).not.toContain("ISO-SECRET");
  });

  it("an invitation's raw token is never stored — only its hash", async () => {
    const rows = await prisma.invitation.findMany({ where: { tenantId: tenantA } });
    for (const row of rows) {
      expect(row).not.toHaveProperty("token");
      expect(row.tokenHash).toBeTruthy();
    }
  });

  it("a Tenant-A session can only read Tenant-A payroll runs and lines", async () => {
    const user = await requireSession();
    const db = forTenant(user.tenantId);

    const runs = await db.payrollRun.findMany();
    expect(runs.length).toBe(1);
    expect(runs[0]!.tenantId).toBe(tenantA);

    const lines = await db.payrollRunLine.findMany();
    expect(lines.length).toBe(1);
    expect(lines[0]!.tenantId).toBe(tenantA);
  });

  it("a Tenant-A session cannot fetch a Tenant-B payroll run by id", async () => {
    const user = await requireSession();
    const db = forTenant(user.tenantId);
    const bRun = await prisma.payrollRun.findFirst({ where: { tenantId: tenantB } });
    expect(await db.payrollRun.findFirst({ where: { id: bRun!.id } })).toBeNull();
  });

  it("scopes payslips, payslip lines and statutory liabilities to the session's tenant (#231)", async () => {
    // These carry `tenantId` and are registered in DIRECT_TENANT_MODELS, so a
    // query with NO tenant filter of its own must still only see one tenant's
    // rows — which is the shape a future caller (#232's run engine) will write.
    const user = await requireSession();
    const db = forTenant(user.tenantId);

    const payslips = await db.payslip.findMany();
    expect(payslips.length).toBe(1);
    expect(payslips[0]!.tenantId).toBe(tenantA);

    const lines = await db.payslipLine.findMany();
    expect(lines.length).toBe(1);
    expect(lines[0]!.tenantId).toBe(tenantA);

    const liabilities = await db.statutoryLiability.findMany();
    expect(liabilities.length).toBe(1);
    expect(liabilities[0]!.tenantId).toBe(tenantA);
  });

  it("a Tenant-A session cannot fetch a Tenant-B payslip by id", async () => {
    const user = await requireSession();
    const db = forTenant(user.tenantId);
    const bPayslip = await prisma.payslip.findFirst({ where: { tenantId: tenantB } });
    expect(await db.payslip.findFirst({ where: { id: bPayslip!.id } })).toBeNull();
  });

  it("an employee appears at most once per payroll run", async () => {
    const run = await prisma.payrollRun.findFirst({ where: { tenantId: tenantA } });
    await expect(
      prisma.payrollRunLine.create({
        data: {
          tenantId: tenantA,
          runId: run!.id,
          employeeId: "iso-emp-A",
          grossPhp: "1.00",
          deductionsPhp: "0.00",
          netPhp: "1.00",
        },
      }),
    ).rejects.toThrow();
  });
});
