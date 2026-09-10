import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma } from "@/lib/generated/prisma/client";

import { prisma } from "@/lib/db";
import { computePayslip, type EarningLine } from "@/lib/payroll/compute/payslip";
import { PH_RULE_SETS } from "@/lib/payroll/statutory/ph-rule-sets";
import type { ResolvedRuleSet } from "@/lib/payroll/statutory/rules";
import { createPayslip } from "@/lib/payroll/payslip/snapshot";
import { getPayoutDestination } from "./portal";
import type { SessionEmployee } from "./session";

/**
 * How an employee gets paid, from their own side (#251).
 *
 * Both states are real answers — a linked account, or a claim link — and the
 * read is session-scoped like everything else on the portal.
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
let onPlatform: string; // email matches a Receiver — pay lands in that account
let claimLink: string; // no matching Receiver — pay arrives as an emailed link
let mismatched: string; // has a receiverId whose email differs from their own
let elsewhere: string; // tenant B

const sessionFor = (employeeId: string, tenantId: string): SessionEmployee => ({
  employeeUserId: "irrelevant",
  employeeId,
  tenantId,
  email: "irrelevant",
  name: "irrelevant",
});

beforeAll(async () => {
  const [a, b] = await Promise.all([
    prisma.tenant.create({ data: { name: `pd-A-${stamp}` } }),
    prisma.tenant.create({ data: { name: `pd-B-${stamp}` } }),
  ]);
  tenantA = a.id;
  tenantB = b.id;

  const mk = (tenantId: string, name: string, receiverId?: string) =>
    prisma.employee.create({
      data: {
        tenantId,
        name,
        email: `${name.toLowerCase()}-${stamp}@example.test`,
        startDate: period(1).start,
        ...(receiverId ? { receiverId } : {}),
      },
    });

  onPlatform = (await mk(tenantA, "Onplatform")).id;
  claimLink = (await mk(tenantA, "Claimlink")).id;
  elsewhere = (await mk(tenantB, "Elsewhere")).id;

  // A Receiver whose email matches the employee's own — which is what the
  // payout path matches on.
  await prisma.receiver.create({
    data: { email: `onplatform-${stamp}@example.test`, passwordHash: "x" },
  });

  // And the trap: an employee whose `receiverId` points at an account with a
  // DIFFERENT email. The payout ignores the FK and looks up their own address,
  // finds nothing, and emails a claim link.
  const otherAccount = await prisma.receiver.create({
    data: { email: `someone-else-${stamp}@example.test`, passwordHash: "x" },
  });
  mismatched = (await mk(tenantA, "Mismatched", otherAccount.id)).id;

  // Two paid payslips; the newer one is what shows.
  for (const [month, amount] of [[1, "500"], [2, "600"]] as const) {
    await createPayslip({
      tenantId: tenantA,
      employeeId: onPlatform,
      period: period(month),
      computation: computePayslip(salary("50000"), PH, period(month)),
      fx: { asset: "XLM", amount: new D(amount), rate: new D("6.24"), asOf: period(month).end },
    });
  }
  // An unpaid payslip: no FX snapshot, so nothing has been "sent".
  await createPayslip({
    tenantId: tenantA,
    employeeId: claimLink,
    period: period(1),
    computation: computePayslip(salary("30000"), PH, period(1)),
  });
});

afterAll(async () => {
  await prisma.payslip.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
  await prisma.employee.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
  await prisma.receiver.deleteMany({ where: { email: { contains: `-${stamp}@example.test` } } });
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  await prisma.$disconnect();
});

describe("payout destination", () => {
  it("names the account when the employee's own email is on-platform", async () => {
    const payout = await getPayoutDestination(sessionFor(onPlatform, tenantA));
    expect(payout.account?.email).toBe(`onplatform-${stamp}@example.test`);
  });

  it("reports no account as a real state, not an error", async () => {
    // The claim-link case (#184): pay arrives by email and they choose where it
    // lands. Null here is what the page turns into that explanation.
    const payout = await getPayoutDestination(sessionFor(claimLink, tenantA));
    expect(payout.account).toBeNull();
  });

  it("follows the email the payment routes on, not receiverId", async () => {
    // The trap: this employee HAS a `receiverId`, pointing at an account with a
    // different email. Nothing in the payout path reads that FK —
    // `createPoolBatch` looks up the employee's OWN email and, finding no
    // Receiver, emails a claim link. A page derived from `receiverId` would name
    // an inbox the money never reaches, which is exactly the failure the
    // no-account copy exists to prevent.
    const employee = await prisma.employee.findUniqueOrThrow({ where: { id: mismatched } });
    expect(employee.receiverId).not.toBeNull(); // the FK really is set

    const payout = await getPayoutDestination(sessionFor(mismatched, tenantA));
    expect(payout.account).toBeNull(); // …and the page says "claim link", correctly
  });

  it("shows the most recent payout, not the first", async () => {
    const payout = await getPayoutDestination(sessionFor(onPlatform, tenantA));
    expect(payout.lastPayout?.amount).toBe("600");
    expect(payout.lastPayout?.asset).toBe("XLM");
    expect(payout.lastPayout?.onPeriodStart.startsWith("2026-02")).toBe(true);
  });

  it("reports no payout when nothing has actually been sent", async () => {
    // A payslip exists, but it carries no FX snapshot — it was computed, not paid.
    const payout = await getPayoutDestination(sessionFor(claimLink, tenantA));
    expect(payout.lastPayout).toBeNull();
  });

  it("is scoped by tenant and employee", async () => {
    // A forged session pairing one tenant with another's employee sees nothing.
    expect((await getPayoutDestination(sessionFor(onPlatform, tenantB))).account).toBeNull();
    expect((await getPayoutDestination(sessionFor(onPlatform, tenantB))).lastPayout).toBeNull();
    expect((await getPayoutDestination(sessionFor(elsewhere, tenantA))).account).toBeNull();
  });

  it("never carries a claim-link token", async () => {
    // The token is a bearer credential for one payment. The portal says a link
    // was sent, never what it is.
    const payout = await getPayoutDestination(sessionFor(claimLink, tenantA));
    expect(JSON.stringify(payout)).not.toMatch(/token|tokenHash|claimUrl/i);
  });
});
