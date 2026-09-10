import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma } from "@/lib/generated/prisma/client";

import { prisma } from "@/lib/db";
import { computePayslip, type EarningLine } from "@/lib/payroll/compute/payslip";
import { PH_RULE_SETS } from "@/lib/payroll/statutory/ph-rule-sets";
import type { ResolvedRuleSet } from "@/lib/payroll/statutory/rules";
import { createPayslip } from "@/lib/payroll/payslip/snapshot";
import { payslipDoc } from "@/lib/payroll/payslip/pdf";
import { listPortalPayslips, getPortalPayslip, portalYtd } from "./portal";
import { peso } from "@/lib/payroll/payslip/format";
import type { SessionEmployee } from "./session";

/**
 * Payslips in the employee portal (#245).
 *
 * The property under test is the one the portal is built on: an employee reads
 * their own records and nobody else's, and the identity comes from the session
 * rather than from anything in the request.
 */

const D = Prisma.Decimal;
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

const period = (month: number) => ({
  start: new Date(Date.UTC(2026, month - 1, 1)),
  end: new Date(Date.UTC(2026, month - 1, 28)),
});

const salary = (amount: string): EarningLine[] => [
  { label: "Monthly basic", kind: "BASE_SALARY", amountPhp: new D(amount) },
];

let tenantA: string;
let tenantB: string;
let alice: string;
let bob: string; // same tenant as Alice
let carol: string; // tenant B
let alicePayslipIds: string[] = [];
let bobPayslipId: string;

const sessionFor = (employeeId: string, tenantId: string): SessionEmployee => ({
  employeeUserId: "irrelevant",
  employeeId,
  tenantId,
  email: "irrelevant",
  name: "irrelevant",
});

beforeAll(async () => {
  const [a, b] = await Promise.all([
    prisma.tenant.create({ data: { name: `ps-A-${stamp}` } }),
    prisma.tenant.create({ data: { name: `ps-B-${stamp}` } }),
  ]);
  tenantA = a.id;
  tenantB = b.id;

  const mk = (tenantId: string, name: string) =>
    prisma.employee.create({
      data: {
        tenantId,
        name,
        email: `${name.toLowerCase()}-${stamp}@example.test`,
        startDate: period(1).start,
      },
    });
  alice = (await mk(tenantA, "Alice")).id;
  bob = (await mk(tenantA, "Bob")).id;
  carol = (await mk(tenantB, "Carol")).id;

  // Two months for Alice, one for Bob, one for Carol.
  for (const month of [1, 2]) {
    const issued = await createPayslip({
      tenantId: tenantA,
      employeeId: alice,
      period: period(month),
      computation: computePayslip(salary("50000"), PH, period(month)),
    });
    alicePayslipIds.push(issued.id);
  }
  bobPayslipId = (
    await createPayslip({
      tenantId: tenantA,
      employeeId: bob,
      period: period(1),
      computation: computePayslip(salary("30000"), PH, period(1)),
    })
  ).id;
  await createPayslip({
    tenantId: tenantB,
    employeeId: carol,
    period: period(1),
    computation: computePayslip(salary("40000"), PH, period(1)),
  });
});

afterAll(async () => {
  await prisma.payslip.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
  await prisma.employee.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  await prisma.$disconnect();
});

describe("an employee sees their own payslips", () => {
  it("lists only their own, newest period first", async () => {
    const list = await listPortalPayslips(sessionFor(alice, tenantA));

    expect(list).toHaveLength(2);
    expect(list.every((p) => p.employeeId === alice)).toBe(true);
    expect(new Date(list[0]!.periodStart).getTime()).toBeGreaterThan(
      new Date(list[1]!.periodStart).getTime(),
    );
  });

  it("cannot open a colleague's payslip, even in the same tenant", async () => {
    // Bob's id is real, and Alice's session is real. The pairing is what fails.
    expect(await getPortalPayslip(sessionFor(alice, tenantA), bobPayslipId)).toBeNull();

    // …and Bob can open his own, so the id itself is fine.
    expect(await getPortalPayslip(sessionFor(bob, tenantA), bobPayslipId)).not.toBeNull();
  });

  it("cannot open a payslip across tenants", async () => {
    expect(await getPortalPayslip(sessionFor(alice, tenantB), alicePayslipIds[0]!)).toBeNull();
    expect(await listPortalPayslips(sessionFor(carol, tenantA))).toHaveLength(0);
  });

  it("returns null for an unknown id — the same answer as a forbidden one", async () => {
    // Indistinguishable on purpose: a 403 would confirm the id is real.
    expect(await getPortalPayslip(sessionFor(alice, tenantA), "no-such-payslip")).toBeNull();
  });
});

describe("year to date", () => {
  it("sums the employee's own payslips for the year", async () => {
    const ytd = await portalYtd(sessionFor(alice, tenantA), 2026);
    const list = await listPortalPayslips(sessionFor(alice, tenantA));
    const expected = list.reduce((t, p) => t.plus(p.netPhp), new D(0));

    expect(ytd.netPhp).toBe(expected.toString());
    // Bob's payslip is in the same tenant and the same year, and is not in it.
    expect(new D(ytd.grossPhp).toString()).toBe("100000");
  });

  it("a payslip's YTD is cumulative THROUGH its own period, not through today", async () => {
    // Alice has January and February payslips. Opening January's in June must
    // show January's figures — a document whose totals change depending on when
    // you print it is not a record of anything, and it is what an employee
    // reconciles against their BIR 2316.
    const list = await listPortalPayslips(sessionFor(alice, tenantA));
    const january = list.find((p) => p.periodStart.startsWith("2026-01"))!;
    const february = list.find((p) => p.periodStart.startsWith("2026-02"))!;

    const asOfJanuary = await portalYtd(sessionFor(alice, tenantA), 2026, new Date(january.periodStart));
    expect(asOfJanuary.grossPhp).toBe(new D(january.grossPhp).toString());
    expect(asOfJanuary.netPhp).toBe(new D(january.netPhp).toString());

    // February's carries both.
    const asOfFebruary = await portalYtd(sessionFor(alice, tenantA), 2026, new Date(february.periodStart));
    expect(asOfFebruary.grossPhp).toBe(new D(january.grossPhp).plus(february.grossPhp).toString());

    // …and the unbounded form — what the dashboard uses — still sums the year.
    expect((await portalYtd(sessionFor(alice, tenantA), 2026)).grossPhp).toBe(asOfFebruary.grossPhp);
  });

  it("includes a second payslip issued for the same period", async () => {
    // A 13th-month or off-cycle run for a period the monthly run already
    // covered (#232 allows it), so the bound is `lte`, not `lt`.
    const bonus = await createPayslip({
      tenantId: tenantA,
      employeeId: alice,
      period: period(2),
      computation: computePayslip(salary("10000"), PH, period(2)),
    });

    const asOfFebruary = await portalYtd(sessionFor(alice, tenantA), 2026, new Date(bonus.periodStart));
    expect(new D(asOfFebruary.grossPhp).gte("110000")).toBe(true);

    await prisma.payslip.delete({ where: { id: bonus.id } });
  });

  it("is zero for a year with no payslips rather than falling back to another", async () => {
    expect((await portalYtd(sessionFor(alice, tenantA), 2025)).netPhp).toBe("0");
  });
});

describe("what the payslip shows", () => {
  it("keeps the employer contributions out of the deductions total", async () => {
    const payslip = (await getPortalPayslip(sessionFor(alice, tenantA), alicePayslipIds[0]!))!;

    const deductions = payslip.lines.filter(
      (l) => l.kind === "STATUTORY_EE" || l.kind === "TAX" || l.kind === "POST_TAX",
    );
    const employer = payslip.lines.filter((l) => l.kind === "STATUTORY_ER");

    expect(employer.length).toBeGreaterThan(0);
    expect(employer.every((l) => new D(l.amountPhp).eq(0))).toBe(true);
    expect(
      deductions.reduce((t, l) => t.plus(l.amountPhp), new D(0)).toString(),
    ).toBe(new D(payslip.deductionsPhp).toString());
  });

  it("carries the schedule version that produced each deduction", async () => {
    const payslip = (await getPortalPayslip(sessionFor(alice, tenantA), alicePayslipIds[0]!))!;
    for (const line of payslip.lines.filter((l) => l.kind === "STATUTORY_EE" || l.kind === "TAX")) {
      expect(line.ruleSetVersion).toMatch(/^PH-[A-Z_]+-\d{4}-\d{2}$/);
    }
  });

  it("puts nothing in the PDF that is not on the payslip", async () => {
    const payslip = (await getPortalPayslip(sessionFor(alice, tenantA), alicePayslipIds[0]!))!;
    const doc = payslipDoc({
      payslip,
      employeeName: "Alice",
      employerName: "Acme",
      ytd: await portalYtd(sessionFor(alice, tenantA), 2026),
    });

    const rendered = JSON.stringify(doc);
    // The projection carries no metadata bag or ip, so neither can reach the
    // document — this asserts the property rather than trusting the type.
    expect(rendered).not.toMatch(/viewKey|token|metadata|"ip"/i);
    expect(doc.tables.some((t) => t.heading.includes("not deducted from your pay"))).toBe(true);
  });
});

describe("peso formatting", () => {
  it("groups thousands and always shows centavos", () => {
    expect(peso("50000")).toBe("₱50,000.00");
    expect(peso("1234567.5")).toBe("₱1,234,567.50");
    expect(peso("0")).toBe("₱0.00");
    expect(peso("999")).toBe("₱999.00");
  });

  it("keeps a negative net readable rather than mangling the sign", () => {
    // #230 does not clamp, so a negative net is a real value a payslip can show.
    expect(peso("-31700")).toBe("-₱31,700.00");
  });
});
