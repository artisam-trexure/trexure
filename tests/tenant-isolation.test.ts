import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// requireSession resolves to a Tenant-A admin without touching cookies/DB sessions.
const SESSION_USER = { id: "iso-user-a", username: "iso-a", role: "ADMIN", tenantId: "" } as {
  id: string; username: string; role: "ADMIN" | "MEMBER"; tenantId: string;
};
vi.mock("@/lib/auth/session", () => ({
  requireSession: async () => SESSION_USER,
}));

import { prisma, forTenant } from "@/lib/db";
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

  // One payroll run (with a line) per tenant — #228.
  for (const [tenantId, tag] of [[tenantA, "A"], [tenantB, "B"]] as const) {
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
  }
});

afterAll(async () => {
  await prisma.payrollRun.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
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
