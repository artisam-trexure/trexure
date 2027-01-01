import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { Prisma } from "@/lib/generated/prisma/client";

import { prisma } from "@/lib/db";
import { setAdvancePolicy, listAdvances, requestAdvance } from "@/lib/hr/advances";
import { portalEligibility, requestPortalAdvance } from "./advances";
import type { SessionEmployee } from "./session";

/**
 * Requesting a salary advance from the portal (#249).
 *
 * The boundary is what is new here — the employee comes from the session — so
 * that is what these pin, alongside the guarantees the existing flow already
 * makes and this must not weaken.
 */

const D = Prisma.Decimal;
const stamp = Date.now();

// Eligibility grows with each day of the month, so on the first days the amounts
// below are over the limit. Only `Date` is faked: the database needs real timers.
const MID_MONTH = new Date("2026-06-15T12:00:00.000Z");

let tenantA: string;
let tenantB: string;
let alice: string;
let bob: string;
let carol: string; // tenant B

const sessionFor = (employeeId: string, tenantId: string): SessionEmployee => ({
  employeeUserId: "irrelevant",
  employeeId,
  tenantId,
  email: "irrelevant",
  name: "irrelevant",
});

async function seed(tenantId: string, name: string, salary: string) {
  const e = await prisma.employee.create({
    data: {
      tenantId,
      name,
      email: `${name.toLowerCase()}-${stamp}@example.test`,
      startDate: new Date("2026-01-01T00:00:00.000Z"),
      packages: {
        create: {
          tenantId,
          effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
          items: {
            create: [{ tenantId, type: "BASE_SALARY", label: "Monthly basic", amount: salary, currency: "PHP" }],
          },
        },
      },
    },
  });
  return e.id;
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: MID_MONTH });
  const [a, b] = await Promise.all([
    prisma.tenant.create({ data: { name: `adv-A-${stamp}` } }),
    prisma.tenant.create({ data: { name: `adv-B-${stamp}` } }),
  ]);
  tenantA = a.id;
  tenantB = b.id;

  alice = await seed(tenantA, "Alice", "60000");
  bob = await seed(tenantA, "Bob", "30000");
  carol = await seed(tenantB, "Carol", "60000");
});

afterAll(async () => {
  await prisma.salaryAdvance.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
  await prisma.employee.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
  await prisma.advancePolicy.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  await prisma.$disconnect();
  vi.useRealTimers();
});

beforeEach(async () => {
  await prisma.salaryAdvance.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
  // Delete rather than upsert: `setAdvancePolicy` leaves an omitted optional
  // field at its previous value, so an `autoApproveUnder` set by one test would
  // silently carry into the next.
  await prisma.advancePolicy.deleteMany({ where: { tenantId: tenantA } });
  await setAdvancePolicy(tenantA, { maxPercentAccrued: 50, feePercent: 2 });
});

describe("eligibility", () => {
  it("is the employee's own, from the session", async () => {
    const forAlice = await portalEligibility(sessionFor(alice, tenantA));
    const forBob = await portalEligibility(sessionFor(bob, tenantA));

    expect(new D(forAlice.monthlyBase).toString()).toBe("60000");
    expect(new D(forBob.monthlyBase).toString()).toBe("30000");
    expect(forAlice.feePercent).toBe("2");
  });

  it("does not resolve an employee from another tenant", async () => {
    // The pairing is wrong, so there is no package to read and nothing accrues.
    const crossed = await portalEligibility(sessionFor(alice, tenantB));
    expect(new D(crossed.monthlyBase).toString()).toBe("0");
    expect(new D(crossed.eligible).toString()).toBe("0");
  });
});

describe("requesting", () => {
  it("files against the session's own employee", async () => {
    const advance = await requestPortalAdvance(sessionFor(alice, tenantA), "1000");

    expect(advance.employeeId).toBe(alice);
    expect(new D(advance.amount).toString()).toBe("1000");
    expect(new D(advance.fee).toString()).toBe("20"); // 2% of 1,000
    expect(new D(advance.outstanding).toString()).toBe("1020");
  });

  it("records that the employee asked, not that HR filed it", async () => {
    const advance = await requestPortalAdvance(sessionFor(alice, tenantA), "500");
    const row = await prisma.salaryAdvance.findUniqueOrThrow({ where: { id: advance.id } });

    // Null requester distinguishes "they asked" from "HR filed it for them".
    expect(row.createdByUserId).toBeNull();
  });

  it("refuses more than the employee has earned, naming the limit", async () => {
    const { eligible } = await portalEligibility(sessionFor(alice, tenantA));
    const tooMuch = new D(eligible).plus(1).toString();

    await expect(requestPortalAdvance(sessionFor(alice, tenantA), tooMuch)).rejects.toMatchObject({
      status: 400,
    });
    await expect(requestPortalAdvance(sessionFor(alice, tenantA), tooMuch)).rejects.toThrow(/Eligible for at most/);
  });

  it("honours the tenant's auto-approve threshold, exactly as the HR path does", async () => {
    await setAdvancePolicy(tenantA, { maxPercentAccrued: 50, feePercent: 0, autoApproveUnder: "1000" });

    const small = await requestPortalAdvance(sessionFor(alice, tenantA), "500");
    expect(small.status).toBe("APPROVED");

    const large = await requestPortalAdvance(sessionFor(alice, tenantA), "5000");
    expect(large.status).toBe("REQUESTED");
  });

  it("refuses an employee who is not ACTIVE", async () => {
    await prisma.employee.update({ where: { id: bob }, data: { status: "TERMINATED" } });

    await expect(requestPortalAdvance(sessionFor(bob, tenantA), "100")).rejects.toMatchObject({ status: 409 });

    await prisma.employee.update({ where: { id: bob }, data: { status: "ACTIVE" } });
  });

  it("refuses a session pairing one tenant with another's employee", async () => {
    await expect(requestPortalAdvance(sessionFor(carol, tenantA), "100")).rejects.toMatchObject({ status: 404 });
    expect(await listAdvances(tenantA, carol)).toHaveLength(0);
  });

  it("refuses a negative amount, which would otherwise INFLATE the cap", async () => {
    // The path this closes: a negative amount is never greater than a
    // non-negative eligible, so the cap check passes; the row lands with a
    // negative `outstanding`; and the next eligibility subtracts that negative
    // from the maximum, raising it. No concurrency needed — it defeats the same
    // invariant the row lock protects, by the front door.
    const before = await portalEligibility(sessionFor(alice, tenantA));

    await expect(requestPortalAdvance(sessionFor(alice, tenantA), "-1000")).rejects.toMatchObject({
      status: 400,
    });

    const after = await portalEligibility(sessionFor(alice, tenantA));
    expect(after.eligible).toBe(before.eligible);
    expect(await listAdvances(tenantA, alice)).toHaveLength(0);
  });

  it("refuses zero and a non-numeric amount with a 400, not a 500", async () => {
    // `new Decimal("abc")` throws inside the calculation, and a DecimalError is
    // not an AppError — it used to surface as a 500.
    for (const bad of ["0", "abc", ""]) {
      await expect(requestPortalAdvance(sessionFor(alice, tenantA), bad)).rejects.toMatchObject({
        status: 400,
      });
    }
    expect(await listAdvances(tenantA, alice)).toHaveLength(0);
  });

  it("validates identically to the HR door", async () => {
    // The two doors used to have two schemas, and the portal's was weaker.
    for (const bad of ["-1000", "0", "abc"]) {
      await expect(requestPortalAdvance(sessionFor(alice, tenantA), bad)).rejects.toMatchObject({
        status: 400,
      });
      await expect(
        requestAdvance(tenantA, null, { employeeId: alice, amount: bad }),
      ).rejects.toMatchObject({ status: 400 });
    }
  });

  it("keeps the earned-wage cap under concurrent requests", async () => {
    // Two requests that each pass on their own but cannot both fit. Before the
    // employee row lock this failed: at READ COMMITTED both transactions read
    // the outstanding total before either inserted, so both saw the same
    // headroom and both committed, putting the employee past the cap with two
    // valid-looking rows.
    const { eligible } = await portalEligibility(sessionFor(alice, tenantA));
    const each = new D(eligible).div(2).plus(1).toDecimalPlaces(2).toString();

    const outcomes = await Promise.allSettled([
      requestPortalAdvance(sessionFor(alice, tenantA), each),
      requestPortalAdvance(sessionFor(alice, tenantA), each),
    ]);

    const granted = await listAdvances(tenantA, alice);
    const total = granted.reduce((t, a) => t.plus(a.amount), new D(0));

    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    expect(granted).toHaveLength(1);
    expect(total.lte(new D(eligible))).toBe(true);
  });
});
