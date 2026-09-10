import { describe, it, expect, beforeAll, afterAll } from "vitest";

import { prisma, forTenant } from "@/lib/db";
import { resolveRuleSet, requireRuleSet, listRuleSets } from "./rules";
import { seedPhStatutoryRuleSets } from "./seed-rule-sets";

/**
 * Effective-dated lookup, against real Postgres. The property that matters: a
 * payslip regenerated for a past period must resolve the schedule that was in
 * force THEN, not the one in force today.
 */

const J = `TEST-${Date.now()}`; // an isolated jurisdiction, so these rows can't collide
let tenantA: string;
let tenantB: string;

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

beforeAll(async () => {
  const [a, b] = await Promise.all([
    prisma.tenant.create({ data: { name: `stat-A-${Date.now()}` } }),
    prisma.tenant.create({ data: { name: `stat-B-${Date.now()}` } }),
  ]);
  tenantA = a.id;
  tenantB = b.id;

  await seedPhStatutoryRuleSets(prisma);

  // Two generations of the same kind in a throwaway jurisdiction.
  await prisma.statutoryRuleSet.createMany({
    data: [
      {
        jurisdiction: J,
        kind: "PHILHEALTH",
        shape: "PERCENTAGE_BOUNDED",
        version: `${J}-2024-01`,
        effectiveFrom: day("2024-01-01"),
        effectiveTo: day("2024-12-31"),
        source: "Test Circular No. 1",
        rules: { salaryFloor: null, salaryCeiling: null, employeeRateTiers: [{ upTo: null, rateBp: 400 }], employerRateBp: 400 },
      },
      {
        jurisdiction: J,
        kind: "PHILHEALTH",
        shape: "PERCENTAGE_BOUNDED",
        version: `${J}-2025-01`,
        effectiveFrom: day("2025-01-01"),
        effectiveTo: null,
        source: "Test Circular No. 2",
        rules: { salaryFloor: null, salaryCeiling: null, employeeRateTiers: [{ upTo: null, rateBp: 500 }], employerRateBp: 500 },
      },
    ],
  });
});

afterAll(async () => {
  await prisma.statutoryRuleSet.deleteMany({ where: { jurisdiction: J } });
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  await prisma.$disconnect();
});

describe("statutory rule-set lookup (#229)", () => {
  it("resolves the schedule in force on a historical date, not today's", async () => {
    const then = await resolveRuleSet(J, "PHILHEALTH", day("2024-06-30"));
    expect(then?.version).toBe(`${J}-2024-01`);

    const now = await resolveRuleSet(J, "PHILHEALTH", day("2026-06-30"));
    expect(now?.version).toBe(`${J}-2025-01`);
  });

  it("switches generation exactly on the effective boundary", async () => {
    expect((await resolveRuleSet(J, "PHILHEALTH", day("2024-12-31")))?.version).toBe(`${J}-2024-01`);
    expect((await resolveRuleSet(J, "PHILHEALTH", day("2025-01-01")))?.version).toBe(`${J}-2025-01`);
  });

  it("returns null before the earliest schedule rather than guessing", async () => {
    expect(await resolveRuleSet(J, "PHILHEALTH", day("2023-12-31"))).toBeNull();
  });

  it("requireRuleSet throws 422 rather than letting payroll skip a deduction", async () => {
    await expect(requireRuleSet(J, "SSS", day("2026-01-01"))).rejects.toMatchObject({ status: 422 });
    await expect(requireRuleSet(J, "PHILHEALTH", day("2023-01-01"))).rejects.toMatchObject({ status: 422 });
  });

  it("resolves all four seeded PH kinds for a 2026 payroll date", async () => {
    for (const kind of ["SSS", "PHILHEALTH", "PAGIBIG", "WITHHOLDING_TAX"] as const) {
      const set = await requireRuleSet("PH", kind, day("2026-01-31"));
      expect(set.source).toBeTruthy();
      expect(set.rules).toBeTruthy();
    }
  });

  it("is GLOBAL reference data — readable identically from any tenant's client", async () => {
    // The acceptance criterion: StatutoryRuleSet must NOT be tenant-scoped. If
    // it were added to DIRECT_TENANT_MODELS, forTenant() would inject a
    // tenantId filter and both of these would come back empty.
    const [fromA, fromB] = await Promise.all([
      forTenant(tenantA).statutoryRuleSet.findMany({ where: { jurisdiction: "PH" } }),
      forTenant(tenantB).statutoryRuleSet.findMany({ where: { jurisdiction: "PH" } }),
    ]);

    // Filtered by kind rather than counted outright, so seeding a fifth PH kind
    // later does not fail a test that is about tenant visibility.
    const seededKinds = ["SSS", "PHILHEALTH", "PAGIBIG", "WITHHOLDING_TAX"];
    expect(fromA.filter((r) => seededKinds.includes(r.kind)).length).toBe(4);
    expect(fromA.map((r) => r.version).sort()).toEqual(fromB.map((r) => r.version).sort());
  });

  it("refuses to serve a row whose rules do not match its shape", async () => {
    // The failure mode this guards: `rules` is JSONB, so a row written by hand
    // or by a future admin tool can omit `salaryCeiling` entirely. The reader
    // would then skip the clamp and over-contribute by 50% without raising
    // anything. Parsing at the boundary turns that into the same 422 a missing
    // rule set gets.
    await prisma.statutoryRuleSet.create({
      data: {
        jurisdiction: J,
        kind: "PAGIBIG",
        shape: "PERCENTAGE_BOUNDED",
        version: `${J}-BAD-01`,
        effectiveFrom: day("2024-01-01"),
        effectiveTo: null,
        source: "Test Circular No. 3 — deliberately malformed",
        rules: { salaryFloor: null, employeeRateTiers: [{ upTo: null, rateBp: 200 }], employerRateBp: 200 },
      },
    });

    await expect(requireRuleSet(J, "PAGIBIG", day("2026-01-01"))).rejects.toMatchObject({ status: 422 });
    await expect(resolveRuleSet(J, "PAGIBIG", day("2026-01-01"))).rejects.toMatchObject({ status: 422 });
  });

  it("lists a malformed row as a failure instead of hiding the whole listing", async () => {
    // The listing is the surface an operator uses to FIND the bad row, so one
    // unparseable row must not take the readable ones down with it.
    const listed = await listRuleSets(J);
    const bad = listed.find((r) => !r.ok);

    expect(bad).toBeDefined();
    expect(bad!.ok).toBe(false);
    if (!bad!.ok) {
      expect(bad!.version).toBe(`${J}-BAD-01`);
      expect(bad!.error).toMatch(/salaryCeiling/);
    }
    // …and the well-formed rows in the same jurisdiction still came back.
    expect(listed.filter((r) => r.ok).length).toBeGreaterThan(0);
  });

  it("seeding twice is idempotent — no duplicates, no drift", async () => {
    const before = await listRuleSets("PH");
    await seedPhStatutoryRuleSets(prisma);
    const after = await listRuleSets("PH");

    expect(after).toHaveLength(before.length);
    expect(after.every((r) => r.ok)).toBe(true);
    const ids = (rows: typeof after) => rows.map((r) => (r.ok ? r.ruleSet.id : r.id)).sort();
    expect(ids(after)).toEqual(ids(before));
  });
});
