import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma } from "@/lib/generated/prisma/client";

import { prisma } from "@/lib/db";
import { computePayslip, type EarningLine } from "../compute/payslip";
import { PH_RULE_SETS } from "../statutory/ph-rule-sets";
import type { ResolvedRuleSet } from "../statutory/rules";
import { createPayslip, listPayslips, getPayslip, ytdTotals, linesFor } from "./snapshot";
import {
  accrueLiabilities,
  liabilityReport,
  markRemitted,
  obligationsFor,
  periodKey,
} from "./liability";
import { payslipDoc, renderPayslipPdf } from "./pdf";

/**
 * Payslip snapshots and the statutory liability ledger (#231), against real
 * Postgres.
 *
 * The two properties that matter: a payslip is a historical fact that a rate
 * change cannot restate, and the FX gap between what is owed (PHP) and what is
 * held (stablecoin) is visible rather than absorbed.
 */

const D = Prisma.Decimal;
const php = (v: string | number) => new D(v);
const stamp = Date.now();

const PH: ResolvedRuleSet[] = PH_RULE_SETS.map((s, i) => ({
  id: `rs_${i}`,
  jurisdiction: s.jurisdiction,
  kind: s.kind,
  shape: s.shape,
  version: s.version,
  effectiveFrom: s.effectiveFrom,
  effectiveTo: s.effectiveTo,
  source: s.source,
  rules: s.rules,
}));

const PERIOD = { start: new Date("2026-01-01T00:00:00.000Z"), end: new Date("2026-01-31T00:00:00.000Z") };
const salary = (amount: string): EarningLine[] => [
  { label: "Monthly basic", kind: "BASE_SALARY", amountPhp: php(amount) },
];

const FX = { asset: "USDC", rate: php("58.50"), asOf: new Date("2026-01-31T00:00:00.000Z") };

let tenantA: string;
let tenantB: string;
let alice: string;

beforeAll(async () => {
  const [a, b] = await Promise.all([
    prisma.tenant.create({ data: { name: `pay-A-${stamp}` } }),
    prisma.tenant.create({ data: { name: `pay-B-${stamp}` } }),
  ]);
  tenantA = a.id;
  tenantB = b.id;
  alice = (
    await prisma.employee.create({
      data: { tenantId: tenantA, name: "Alice", email: `alice-${stamp}@example.test`, startDate: PERIOD.start },
    })
  ).id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  await prisma.$disconnect();
});

describe("payslip lines", () => {
  const computation = computePayslip(salary("50000"), PH, PERIOD, [
    { label: "Salary advance repayment", amountPhp: php("2000"), sourceId: "adv_1" },
  ]);

  it("carries the rule-set version on every line a schedule produced", () => {
    const lines = linesFor(computation);
    for (const l of lines.filter((x) => x.kind === "STATUTORY_EE" || x.kind === "STATUTORY_ER" || x.kind === "TAX")) {
      expect(l.ruleSetVersion).toMatch(/^PH-[A-Z_]+-\d{4}-\d{2}$/);
    }
  });

  it("keeps the employer share out of the employee column entirely", () => {
    const lines = linesFor(computation);
    const employer = lines.filter((l) => l.kind === "STATUTORY_ER");

    expect(employer.length).toBeGreaterThan(0);
    for (const l of employer) {
      // Zero in amountPhp, so no sum over that column can ever pick it up.
      expect(l.amountPhp.toString()).toBe("0");
      expect(l.employerAmountPhp!.gt(0)).toBe(true);
    }
  });

  it("sums to the computation it came from", () => {
    const lines = linesFor(computation);
    const withheld = lines
      .filter((l) => l.kind !== "EARNING" && l.kind !== "STATUTORY_ER")
      .reduce((t, l) => t.plus(l.amountPhp), php(0));
    const earned = lines
      .filter((l) => l.kind === "EARNING")
      .reduce((t, l) => t.plus(l.amountPhp), php(0));

    expect(earned.toString()).toBe(computation.grossPhp.toString());
    expect(withheld.toString()).toBe(computation.deductionsPhp.toString());
  });
});

describe("snapshots are immutable", () => {
  it("a rate change does not alter a payslip already issued", async () => {
    const before = computePayslip(salary("50000"), PH, PERIOD);
    const issued = await createPayslip({
      tenantId: tenantA,
      employeeId: alice,
      period: PERIOD,
      computation: before,
    });

    // A new schedule doubles the PhilHealth employee rate — the shape of an
    // annual circular, and exactly what must NOT reach a historical payslip.
    const laterRules = PH.map((r) =>
      r.kind === "PHILHEALTH"
        ? {
            ...r,
            version: "PH-PHILHEALTH-2027-01",
            rules: {
              ...(r.rules as { employeeRateTiers: { upTo: number | null; rateBp: number }[] }),
              employeeRateTiers: [{ upTo: null, rateBp: 500 }],
            } as typeof r.rules,
          }
        : r,
    );
    const after = computePayslip(salary("50000"), laterRules, PERIOD);
    expect(after.netPhp.toString()).not.toBe(before.netPhp.toString()); // the change is real

    const reread = await getPayslip(tenantA, alice, issued.id);
    expect(reread!.netPhp).toBe(issued.netPhp);
    expect(reread!.lines.find((l) => l.label === "PHILHEALTH")!.ruleSetVersion).toBe("PH-PHILHEALTH-2024-01");
  });

  it("refuses a second payslip for the same run line", async () => {
    const runLineId = `line-${stamp}`;
    const computation = computePayslip(salary("30000"), PH, PERIOD);

    await createPayslip({ tenantId: tenantA, employeeId: alice, period: PERIOD, computation, runLineId });
    await expect(
      createPayslip({ tenantId: tenantA, employeeId: alice, period: PERIOD, computation, runLineId }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("records the FX snapshot as four fields written together", async () => {
    const computation = computePayslip(salary("40000"), PH, PERIOD);
    const issued = await createPayslip({
      tenantId: tenantA,
      employeeId: alice,
      period: PERIOD,
      computation,
      fx: { asset: "USDC", amount: php("500"), rate: php("58.50"), asOf: FX.asOf },
    });

    expect(issued.paidAsset).toBe("USDC");
    expect(issued.fxRate).toBe("58.5");
    expect(issued.fxAsOf).not.toBeNull();
    // The peso figure is untouched by how it was paid.
    expect(issued.netPhp).toBe(computation.netPhp.toString());
  });

  it("is scoped by tenant AND employee", async () => {
    const computation = computePayslip(salary("25000"), PH, PERIOD);
    const issued = await createPayslip({ tenantId: tenantA, employeeId: alice, period: PERIOD, computation });

    expect(await getPayslip(tenantB, alice, issued.id)).toBeNull();
    expect(await getPayslip(tenantA, "some-other-employee", issued.id)).toBeNull();
    expect(await listPayslips(tenantB, alice)).toHaveLength(0);
  });

  it("sums YTD from the stored payslips, not from a recomputation", async () => {
    const ytd = await ytdTotals(tenantA, alice, 2026);
    const stored = await listPayslips(tenantA, alice);
    const expected = stored.reduce((t, p) => t.plus(p.netPhp), php(0));

    expect(ytd.netPhp.toString()).toBe(expected.toString());
    // A payslip in another year does not leak in.
    expect((await ytdTotals(tenantA, alice, 2025)).netPhp.toString()).toBe("0");
  });
});

describe("statutory liability ledger", () => {
  const computation = computePayslip(salary("50000"), PH, PERIOD);
  const period = periodKey(PERIOD.start);

  it("owes each agency the employee AND employer share together", () => {
    const obligations = obligationsFor(computation);
    const sss = obligations.find((o) => o.kind === "SSS")!;

    const ee = computation.statutoryEmployee.find((l) => l.kind === "SSS")!;
    const er = computation.statutoryEmployer.find((l) => l.kind === "SSS")!;
    expect(sss.amountPhp.toString()).toBe(ee.amountPhp.plus(er.amountPhp).plus(er.employerEcPhp).toString());

    expect(obligations.map((o) => o.kind).sort()).toEqual([
      "PAGIBIG",
      "PHILHEALTH",
      "SSS",
      "WITHHOLDING_TAX",
    ]);
  });

  it("accrues per tenant, period and agency, accumulating across employees", async () => {
    await accrueLiabilities({ tenantId: tenantA, period, computation, fx: FX });
    await accrueLiabilities({ tenantId: tenantA, period, computation, fx: FX });

    const rows = await liabilityReport({ tenantId: tenantA, period });
    const sss = rows.find((r) => r.kind === "SSS")!;
    const oneEmployee = obligationsFor(computation).find((o) => o.kind === "SSS")!;

    // Two payslips, one row, double the obligation — not two rows.
    expect(rows.filter((r) => r.kind === "SSS")).toHaveLength(1);
    expect(sss.owedPhp).toBe(oneEmployee.amountPhp.mul(2).toString());
  });

  it("derives the held stablecoin at the rate current when it was set aside", async () => {
    const rows = await liabilityReport({ tenantId: tenantA, period });
    const sss = rows.find((r) => r.kind === "SSS")!;

    expect(sss.heldAsset).toBe("USDC");
    expect(sss.fxRate).toBe("58.5");
    // owed / rate, to 8dp — within a centavo of round-tripping.
    const roundTrip = new D(sss.heldAmount).mul(sss.fxRate);
    expect(roundTrip.minus(new D(sss.owedPhp)).abs().lt(php("0.01"))).toBe(true);
  });

  it("surfaces the FX gap rather than absorbing it", async () => {
    // The peso weakens: the held USDC is now worth MORE pesos than the debt.
    const stronger = await liabilityReport({ tenantId: tenantA, period, currentRate: php("62.00") });
    const sssUp = stronger.find((r) => r.kind === "SSS")!;
    expect(new D(sssUp.fxGapPhp!).gt(0)).toBe(true);

    // The peso strengthens: the held USDC no longer covers the debt, and the
    // employer absorbs the shortfall. The report says so, in its own column.
    const weaker = await liabilityReport({ tenantId: tenantA, period, currentRate: php("54.00") });
    const sssDown = weaker.find((r) => r.kind === "SSS")!;
    expect(new D(sssDown.fxGapPhp!).lt(0)).toBe(true);

    // The authoritative peso figure never moves with the rate.
    expect(sssUp.owedPhp).toBe(sssDown.owedPhp);
  });

  it("reports an unknown gap as unknown, never as zero", async () => {
    const rows = await liabilityReport({ tenantId: tenantA, period });
    expect(rows[0]!.fxGapPhp).toBeNull();
    expect(rows[0]!.heldValuePhp).toBeNull();
  });

  it("opens a new settlement generation rather than restating a remitted row", async () => {
    // The sequence that was wrong: remit a period, then a back-dated hire or an
    // off-cycle run accrues one more payslip for it. Incrementing the settled
    // row would hide the new money from every `status = ACCRUED` query an
    // operator uses to find what still needs paying.
    const late = periodKey(new Date("2026-03-01T00:00:00.000Z"));
    await accrueLiabilities({ tenantId: tenantA, period: late, computation, fx: FX });
    const owedBefore = (await liabilityReport({ tenantId: tenantA, period: late })).find(
      (r) => r.kind === "SSS",
    )!.owedPhp;

    expect(await markRemitted(tenantA, late, "SSS")).toBe(true);
    await accrueLiabilities({ tenantId: tenantA, period: late, computation, fx: FX });

    const rows = (await liabilityReport({ tenantId: tenantA, period: late })).filter(
      (r) => r.kind === "SSS",
    );
    expect(rows).toHaveLength(2);

    const settled = rows.find((r) => r.status === "REMITTED")!;
    const open = rows.find((r) => r.status === "ACCRUED")!;

    // The settled row still says exactly what was paid.
    expect(settled.owedPhp).toBe(owedBefore);
    expect(settled.settlementSeq).toBe(0);
    expect(settled.remittedAt).not.toBeNull();

    // …and the late obligation is visible as still owed.
    expect(open.settlementSeq).toBe(1);
    expect(open.owedPhp).toBe(owedBefore);
  });

  it("collapses concurrent accruals into one row — the race the retry exists for", async () => {
    // Two payslips accruing the FIRST obligation of a period at the same time:
    // both find no open generation and both try to create seq 0. One loses on
    // the unique key, and its whole transaction is aborted by Postgres — which
    // is why the recovery is a retry of the transaction rather than a catch
    // inside it. The observable property is that nothing is lost.
    const p = periodKey(new Date("2026-05-01T00:00:00.000Z"));
    await Promise.all([
      accrueLiabilities({ tenantId: tenantA, period: p, computation, fx: FX }),
      accrueLiabilities({ tenantId: tenantA, period: p, computation, fx: FX }),
    ]);

    const rows = (await liabilityReport({ tenantId: tenantA, period: p })).filter((r) => r.kind === "SSS");
    const oneEmployee = obligationsFor(computation).find((o) => o.kind === "SSS")!;

    expect(rows).toHaveLength(1);
    expect(rows[0]!.settlementSeq).toBe(0);
    // Both obligations are on the row: neither accrual was silently dropped.
    expect(rows[0]!.owedPhp).toBe(oneEmployee.amountPhp.mul(2).toString());
  });

  it("collapses concurrent late accruals after a remittance into one new generation", async () => {
    const p = periodKey(new Date("2026-06-01T00:00:00.000Z"));
    await accrueLiabilities({ tenantId: tenantA, period: p, computation, fx: FX });
    expect(await markRemitted(tenantA, p, "SSS")).toBe(true);

    await Promise.all([
      accrueLiabilities({ tenantId: tenantA, period: p, computation, fx: FX }),
      accrueLiabilities({ tenantId: tenantA, period: p, computation, fx: FX }),
    ]);

    const rows = (await liabilityReport({ tenantId: tenantA, period: p })).filter((r) => r.kind === "SSS");
    const oneEmployee = obligationsFor(computation).find((o) => o.kind === "SSS")!;

    expect(rows).toHaveLength(2);
    const open = rows.find((r) => r.status === "ACCRUED")!;
    expect(open.settlementSeq).toBe(1);
    expect(open.owedPhp).toBe(oneEmployee.amountPhp.mul(2).toString());
  });

  it("keeps accruing into the open generation, not a new one, before any remittance", async () => {
    const p = periodKey(new Date("2026-04-01T00:00:00.000Z"));
    await accrueLiabilities({ tenantId: tenantA, period: p, computation, fx: FX });
    await accrueLiabilities({ tenantId: tenantA, period: p, computation, fx: FX });

    const rows = (await liabilityReport({ tenantId: tenantA, period: p })).filter((r) => r.kind === "SSS");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.settlementSeq).toBe(0);
  });

  it("marks a liability remitted exactly once", async () => {
    expect(await markRemitted(tenantA, period, "SSS")).toBe(true);
    expect(await markRemitted(tenantA, period, "SSS")).toBe(false);

    const rows = await liabilityReport({ tenantId: tenantA, period });
    const sss = rows.find((r) => r.kind === "SSS")!;
    expect(sss.status).toBe("REMITTED");
    expect(sss.remittedAt).not.toBeNull();
  });

  it("refuses a non-positive FX rate rather than dividing by it", async () => {
    await expect(
      accrueLiabilities({ tenantId: tenantA, period, computation, fx: { ...FX, rate: php("0") } }),
    ).rejects.toThrow(/positive/);
  });

  it("keeps one tenant's ledger out of another's", async () => {
    expect(await liabilityReport({ tenantId: tenantB })).toHaveLength(0);
  });
});

describe("periodKey", () => {
  it("reads the month in UTC by default", () => {
    expect(periodKey(new Date("2026-09-01T00:00:00.000Z"))).toBe("2026-09");
    expect(periodKey(new Date("2026-09-30T23:59:59.000Z"))).toBe("2026-09");
  });

  it("reads the month in the given zone — a PH period start is not August", () => {
    // Midnight on 1 September in Manila is 31 August 16:00 UTC. Filing that
    // period's obligations under August is the bug the timeZone argument exists
    // to prevent, and it is settled here rather than after the first caller.
    const phMidnight = new Date("2026-08-31T16:00:00.000Z");
    expect(periodKey(phMidnight)).toBe("2026-08");
    expect(periodKey(phMidnight, "Asia/Manila")).toBe("2026-09");
  });
});

describe("payslip PDF", () => {
  it("shows the employer share in its own table, never among the deductions", async () => {
    const computation = computePayslip(salary("50000"), PH, PERIOD);
    const payslip = await createPayslip({
      tenantId: tenantA,
      employeeId: alice,
      period: { start: new Date("2026-02-01T00:00:00.000Z"), end: new Date("2026-02-28T00:00:00.000Z") },
      computation,
    });

    const doc = payslipDoc({
      payslip,
      employeeName: "Alice",
      employerName: "Acme",
      ytd: { grossPhp: "100000", deductionsPhp: "20000", netPhp: "80000" },
    });

    const deductions = doc.tables.find((t) => t.heading === "Deductions")!;
    const employer = doc.tables.find((t) => t.heading.startsWith("Employer contributions"))!;

    expect(employer.rows.length).toBeGreaterThan(0);
    expect(deductions.rows.length).toBeGreaterThan(0);
    // No row appears in both, and the employer table names itself as not deducted.
    expect(employer.heading).toContain("not deducted from your pay");
    // Columns are [Item, Schedule, Amount] — the amount is the last cell.
    const deductionTotal = deductions.rows.reduce((t, r) => t + Number(r.at(-1)!.replace(/[^\d.]/g, "")), 0);
    expect(deductionTotal).toBeCloseTo(Number(payslip.deductionsPhp), 2);
  });

  it("carries YTD aggregates", () => {
    const doc = payslipDoc({
      payslip: {
        id: "ps_1",
        employeeId: alice,
        periodStart: PERIOD.start.toISOString(),
        periodEnd: PERIOD.end.toISOString(),
        grossPhp: "50000",
        deductionsPhp: "10000",
        netPhp: "40000",
        employerCostPhp: "6000",
        paidAsset: null,
        paidAmount: null,
        fxRate: null,
        fxAsOf: null,
        lines: [],
      },
      employeeName: "Alice",
      employerName: "Acme",
      ytd: { grossPhp: "150000", deductionsPhp: "30000", netPhp: "120000" },
    });

    const ytd = doc.tables.find((t) => t.heading === "Year to date")!;
    expect(ytd.rows).toEqual([
      ["Gross", "PHP 150000.00"],
      ["Deductions", "PHP 30000.00"],
      ["Net", "PHP 120000.00"],
    ]);
  });

  it("renders a real PDF", async () => {
    const buf = await renderPayslipPdf({
      payslip: {
        id: "ps_2",
        employeeId: alice,
        periodStart: PERIOD.start.toISOString(),
        periodEnd: PERIOD.end.toISOString(),
        grossPhp: "50000",
        deductionsPhp: "10000",
        netPhp: "40000",
        employerCostPhp: "6000",
        paidAsset: "USDC",
        paidAmount: "683.76",
        fxRate: "58.50",
        fxAsOf: FX.asOf.toISOString(),
        lines: [],
      },
      employeeName: "Alice",
      employerName: "Acme",
      ytd: { grossPhp: "50000", deductionsPhp: "10000", netPhp: "40000" },
    });

    expect(buf.subarray(0, 4).toString()).toBe("%PDF");
    expect(buf.length).toBeGreaterThan(1000);
  });
});
