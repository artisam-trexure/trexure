import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { Prisma } from "@/lib/generated/prisma/client";

/**
 * The payroll run lifecycle (#232), against real Postgres.
 *
 * The payout rail is mocked, not the database: what these tests are about is
 * the state machine around the money — who may approve, what a second execute
 * does, what one failing line does to everyone else — and that lives in the
 * rows, not in Stellar. `createPoolBatch` is the seam because it is the
 * existing settlement spine this module calls rather than replaces.
 */

type Receiver = { amount: string; ref: string; email?: string };
type BatchRow = { ok: true; paymentId: string; ref: string } | { ok: false; error: string; ref: string };

/** Which receiver refs the fake rail should fail. Set per test. */
let failFor: (r: Receiver, i: number) => string | null = () => null;
let batchCalls: { receivers: Receiver[] }[] = [];
let paymentSeq = 0;

const createPoolBatch = vi.fn(async (_t: string, _u: string, input: { receivers: Receiver[] }) => {
  batchCalls.push({ receivers: input.receivers });
  // Echoes `ref` on every row, success or failure, exactly as the real
  // createPoolBatch does — lifecycle.ts checks it before recording a payment.
  const results: BatchRow[] = input.receivers.map((r, i) => {
    const err = failFor(r, i);
    return err
      ? { ok: false as const, error: err, ref: r.ref }
      : { ok: true as const, paymentId: `pay_${++paymentSeq}`, ref: r.ref };
  });
  return {
    batchId: `batch_${batchCalls.length}`,
    requested: input.receivers.length,
    count: results.filter((r) => r.ok).length,
    totalSourceAmount: "0",
    poolContractId: "CPOOLTEST",
    claimUrl: "http://localhost/claim",
    results,
  };
});

vi.mock("@/lib/pool/batch", () => ({ createPoolBatch: (...a: unknown[]) => createPoolBatch(...(a as [string, string, { receivers: Receiver[] }])) }));

/** Free leaves in the fake pool. Set to a small number to exercise the pre-check. */
let poolCapacity = 100;
const assertPoolCapacity = vi.fn(async (needed: number) => {
  if (needed > poolCapacity) {
    const { AppError } = await import("@/lib/http/problem");
    throw new AppError(
      409,
      "Pool full",
      `The shielded pool has only ${poolCapacity} free slots, but this batch needs ${needed}.`,
    );
  }
});
vi.mock("@/lib/pool/service", () => ({
  assertPoolCapacity: (n: number) => assertPoolCapacity(n),
}));

const { prisma } = await import("@/lib/db");
const { previewRun, approveRun, executeRun, retryLine, getRun, currentPayoutQuote } = await import("./lifecycle");
const { deserializeComputation } = await import("./snapshot-codec");
const { liabilityReport, periodKey } = await import("../payslip/liability");

const D = Prisma.Decimal;
const stamp = Date.now();

const PERIOD = {
  periodStart: new Date("2026-05-01T00:00:00.000Z"),
  periodEnd: new Date("2026-05-31T00:00:00.000Z"),
  payDate: new Date("2026-06-05T00:00:00.000Z"),
};

let tenantId: string;
let maker: string;
let checker: string;
let alice: string;
let bob: string;

async function seedEmployee(name: string, salary: string): Promise<string> {
  const e = await prisma.employee.create({
    data: {
      tenantId,
      name,
      email: `${name.toLowerCase()}-${stamp}@example.test`,
      startDate: PERIOD.periodStart,
      packages: {
        create: {
          tenantId,
          effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
          items: {
            create: [
              { tenantId, type: "BASE_SALARY", label: "Monthly basic", amount: salary, currency: "PHP" },
            ],
          },
        },
      },
    },
  });
  return e.id;
}

beforeAll(async () => {
  const tenant = await prisma.tenant.create({ data: { name: `run-${stamp}` } });
  tenantId = tenant.id;

  const [m, c] = await Promise.all([
    prisma.user.create({ data: { tenantId, username: `maker-${stamp}`, passwordHash: "x", role: "FINANCE" } }),
    prisma.user.create({ data: { tenantId, username: `checker-${stamp}`, passwordHash: "x", role: "ADMIN" } }),
  ]);
  maker = m.id;
  checker = c.id;

  // The statutory schedules the pipeline resolves.
  const { seedPhStatutoryRuleSets } = await import("../statutory/seed-rule-sets");
  await seedPhStatutoryRuleSets(prisma);

  alice = await seedEmployee("Alice", "50000");
  bob = await seedEmployee("Bob", "30000");
});

afterAll(async () => {
  // Children first: Employee/Payslip/PayrollRun cascade from their parents, but
  // User and the payslip/liability rows hold the tenant by a plain FK.
  await prisma.payslip.deleteMany({ where: { tenantId } });
  await prisma.statutoryLiability.deleteMany({ where: { tenantId } });
  await prisma.payrollRun.deleteMany({ where: { tenantId } });
  await prisma.salaryAdvance.deleteMany({ where: { tenantId } });
  await prisma.employee.deleteMany({ where: { tenantId } });
  await prisma.auditLog.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
  await prisma.$disconnect();
});

beforeEach(() => {
  failFor = () => null;
  batchCalls = [];
  poolCapacity = 100;
  createPoolBatch.mockClear();
  assertPoolCapacity.mockClear();
});

describe("preview", () => {
  it("computes a line per eligible employee and leaves the run in DRAFT", async () => {
    const run = await previewRun(tenantId, maker, PERIOD);

    expect(run.status).toBe("DRAFT");
    expect(run.lines).toHaveLength(2);
    expect(run.lines.map((l) => l.employeeName).sort()).toEqual(["Alice", "Bob"]);

    const aliceLine = run.lines.find((l) => l.employeeName === "Alice")!;
    expect(new D(aliceLine.grossPhp).toString()).toBe("50000");
    expect(new D(aliceLine.netPhp).lt(aliceLine.grossPhp)).toBe(true); // deductions came out
    expect(run.lines.every((l) => l.status === "PENDING")).toBe(true);

    // Nothing left the system.
    expect(createPoolBatch).not.toHaveBeenCalled();
  });

  it("recomputing a DRAFT replaces its lines rather than appending", async () => {
    const first = await previewRun(tenantId, maker, PERIOD);
    const again = await previewRun(tenantId, maker, PERIOD, first.id);

    expect(again.id).toBe(first.id);
    expect(again.lines).toHaveLength(2);
    expect(again.lines.map((l) => l.id).sort()).not.toEqual(first.lines.map((l) => l.id).sort());
  });

  it("excludes an employee with no current package rather than paying them ₱0", async () => {
    const noPackage = await prisma.employee.create({
      data: { tenantId, name: "Nopkg", email: `nopkg-${stamp}@example.test`, startDate: PERIOD.periodStart },
    });

    const run = await previewRun(tenantId, maker, PERIOD);
    expect(run.lines.some((l) => l.employeeId === noPackage.id)).toBe(false);

    await prisma.employee.delete({ where: { id: noPackage.id } });
  });

  it("includes employees added after the period, when they started before it ended", async () => {
    // The Week 2 testing guide: added on 1 January, started a year earlier.
    const { onboardEmployee } = await import("@/lib/hr/employees");
    const item = { type: "BASE_SALARY", label: "Base salary", currency: "PHP", cadence: "MONTHLY", convertible: false } as const;
    const ids: string[] = [];
    for (const [name, amount] of [["Maria Test", "30000"], ["Jose Test", "8000"]] as const) {
      const added = await onboardEmployee(
        tenantId,
        maker,
        {
          name,
          email: `${name.split(" ")[0]!.toLowerCase()}-${stamp}@example.test`,
          startDate: new Date("2026-01-05T00:00:00.000Z"),
          status: "ACTIVE",
          package: { items: [{ ...item, amount }] },
        },
        new Date("2027-01-01T08:00:00.000Z"),
      );
      ids.push(added.id);
    }

    const netFor = async (start: string, end: string) => {
      const run = await previewRun(tenantId, maker, {
        periodStart: new Date(start),
        periodEnd: new Date(end),
        payDate: new Date("2027-02-05"),
      });
      return ids.map((id) => {
        const line = run.lines.find((l) => l.employeeId === id);
        return line ? new D(line.netPhp).toFixed(2) : null;
      });
    };
    expect(await netFor("2026-12-01", "2026-12-31")).toEqual(["26542.50", "7190.00"]);
    expect(await netFor("2027-01-01", "2027-01-31")).toEqual(["26542.50", "7190.00"]);

    await prisma.employee.deleteMany({ where: { id: { in: ids } } });
  });

  it("rejects a period that ends before it starts", async () => {
    await expect(
      previewRun(tenantId, maker, { ...PERIOD, periodEnd: new Date("2026-04-01T00:00:00.000Z") }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("approve — maker-checker", () => {
  it("refuses to let the creator approve their own run", async () => {
    const run = await previewRun(tenantId, maker, PERIOD);
    await expect(approveRun(tenantId, maker, run.id)).rejects.toMatchObject({ status: 409 });

    // …and the run is untouched, not half-approved.
    const after = await getRun(tenantId, run.id);
    expect(after.status).toBe("DRAFT");
    expect(after.approvedByUserId).toBeNull();
  });

  it("lets a second person approve", async () => {
    const run = await previewRun(tenantId, maker, PERIOD);
    const approved = await approveRun(tenantId, checker, run.id);

    expect(approved.status).toBe("APPROVED");
    expect(approved.approvedByUserId).toBe(checker);
    expect(approved.approvedAt).not.toBeNull();
  });

  it("refuses to approve twice", async () => {
    const run = await previewRun(tenantId, maker, PERIOD);
    await approveRun(tenantId, checker, run.id);
    await expect(approveRun(tenantId, checker, run.id)).rejects.toMatchObject({ status: 409 });
  });

  it("refuses to recompute an approved run", async () => {
    const run = await previewRun(tenantId, maker, PERIOD);
    await approveRun(tenantId, checker, run.id);
    await expect(previewRun(tenantId, maker, PERIOD, run.id)).rejects.toMatchObject({ status: 409 });
  });
});

describe("execute", () => {
  it("only runs from APPROVED", async () => {
    const draft = await previewRun(tenantId, maker, PERIOD);
    await expect(executeRun(tenantId, draft.id)).rejects.toMatchObject({ status: 409 });
    expect(createPoolBatch).not.toHaveBeenCalled();
  });

  it("pays every line and completes", async () => {
    const run = await approveRun(tenantId, checker, (await previewRun(tenantId, maker, PERIOD)).id);
    const { run: done, paid, failed } = await executeRun(tenantId, run.id);

    expect(paid).toBe(2);
    expect(failed).toBe(0);
    expect(done.status).toBe("COMPLETED");
    expect(done.batchId).not.toBeNull();
    expect(done.lines.every((l) => l.paymentId !== null)).toBe(true);
  });

  it("does not double-pay when executed twice", async () => {
    const run = await approveRun(tenantId, checker, (await previewRun(tenantId, maker, PERIOD)).id);
    const first = await executeRun(tenantId, run.id);

    // The second call is refused outright — the run is no longer APPROVED.
    await expect(executeRun(tenantId, run.id)).rejects.toMatchObject({ status: 409 });

    expect(createPoolBatch).toHaveBeenCalledTimes(1);
    const after = await getRun(tenantId, run.id);
    expect(after.lines.map((l) => l.paymentId)).toEqual(first.run.lines.map((l) => l.paymentId));
  });

  it("one failing line does not abort the run", async () => {
    failFor = (r) => (r.ref.includes("Bob") ? "insufficient pool liquidity" : null);

    const run = await approveRun(tenantId, checker, (await previewRun(tenantId, maker, PERIOD)).id);
    const { run: done, paid, failed } = await executeRun(tenantId, run.id);

    expect(paid).toBe(1);
    expect(failed).toBe(1);
    expect(done.status).toBe("PARTIALLY_FAILED");

    const bobLine = done.lines.find((l) => l.employeeName === "Bob")!;
    expect(bobLine.status).toBe("FAILED");
    expect(bobLine.paymentId).toBeNull();
    expect(bobLine.failureReason).toContain("liquidity");

    // Alice was paid regardless.
    const aliceLine = done.lines.find((l) => l.employeeName === "Alice")!;
    expect(aliceLine.status).toBe("PAID");
    expect(aliceLine.paymentId).not.toBeNull();
  });

  it("converts net PHP to the payout asset at one quote for the whole run", async () => {
    const run = await approveRun(tenantId, checker, (await previewRun(tenantId, maker, PERIOD)).id);
    const quote = currentPayoutQuote();
    await executeRun(tenantId, run.id, quote);

    const view = await getRun(tenantId, run.id);
    for (const [i, receiver] of batchCalls[0]!.receivers.entries()) {
      const line = view.lines[i]!;
      const expected = new D(line.netPhp).div(quote.phpPerUnit).toDecimalPlaces(7, Prisma.Decimal.ROUND_DOWN);
      expect(receiver.amount).toBe(expected.toString());
    }
  });

  it("writes a payslip and accrues the liability for each paid line", async () => {
    const run = await approveRun(tenantId, checker, (await previewRun(tenantId, maker, PERIOD)).id);
    await executeRun(tenantId, run.id);

    const view = await getRun(tenantId, run.id);
    for (const line of view.lines.filter((l) => l.status === "PAID")) {
      const payslip = await prisma.payslip.findUnique({ where: { runLineId: line.id } });
      expect(payslip).not.toBeNull();
      expect(payslip!.netPhp.toString()).toBe(new D(line.netPhp).toString());
      // The payout asset and rate are snapshotted onto the payslip.
      expect(payslip!.paidAsset).toBe("XLM");
      expect(payslip!.fxRate).not.toBeNull();
    }

    const ledger = await liabilityReport({ tenantId, period: periodKey(PERIOD.periodStart) });
    expect(ledger.map((r) => r.kind).sort()).toEqual(["PAGIBIG", "PHILHEALTH", "SSS", "WITHHOLDING_TAX"]);
    expect(ledger.every((r) => new D(r.owedPhp).gt(0))).toBe(true);
  });

  it("skips a line with no positive net rather than attempting a payout", async () => {
    // An advance repayment larger than net: #230 returns a negative net and the
    // run has nothing to disburse. SKIPPED, not FAILED — there is nothing to
    // retry.
    const carol = await seedEmployee("Carol", "12000");
    await prisma.salaryAdvance.create({
      data: { tenantId, employeeId: carol, amount: "50000", fee: "0", outstanding: "50000", status: "DISBURSED" },
    });

    const run = await approveRun(tenantId, checker, (await previewRun(tenantId, maker, PERIOD)).id);
    await executeRun(tenantId, run.id);

    const view = await getRun(tenantId, run.id);
    const carolLine = view.lines.find((l) => l.employeeName === "Carol")!;
    expect(carolLine.status).toBe("SKIPPED");
    expect(carolLine.paymentId).toBeNull();
    expect(new D(carolLine.netPhp).lte(0)).toBe(true);

    // …and it was never offered to the payout rail.
    expect(batchCalls[0]!.receivers.some((r) => r.ref.includes("Carol"))).toBe(false);

    await prisma.salaryAdvance.deleteMany({ where: { employeeId: carol } });
    await prisma.payrollRunLine.deleteMany({ where: { employeeId: carol } });
    await prisma.employee.delete({ where: { id: carol } });
  });
});

describe("approval freezes the payslip, not just the total", () => {
  it("writes the payslip from the approved computation, not from today's package", async () => {
    // The window this closes: something changes between approval and payday. A
    // fresh computation at settlement would put a netPhp on the payslip that
    // disagrees with the paidAmount printed beside it — in the one document the
    // employee is given as the record of their pay.
    const dave = await seedEmployee("Dave", "40000");
    const run = await approveRun(tenantId, checker, (await previewRun(tenantId, maker, PERIOD)).id);
    const approvedLine = (await getRun(tenantId, run.id)).lines.find((l) => l.employeeName === "Dave")!;

    // A raise, and a new advance, both landing after approval.
    const pkg = await prisma.compensationPackage.findFirstOrThrow({ where: { employeeId: dave } });
    await prisma.packageItem.updateMany({ where: { packageId: pkg.id }, data: { amount: "90000" } });
    await prisma.salaryAdvance.create({
      data: { tenantId, employeeId: dave, amount: "5000", fee: "0", outstanding: "5000", status: "DISBURSED" },
    });

    await executeRun(tenantId, run.id);

    const payslip = await prisma.payslip.findUniqueOrThrow({ where: { runLineId: approvedLine.id } });
    expect(payslip.grossPhp.toString()).toBe("40000"); // the approved figure, not 90000
    expect(payslip.netPhp.toString()).toBe(new D(approvedLine.netPhp).toString());

    // …and the payslip agrees with what was actually paid.
    const paidAmount = new D(approvedLine.netPhp)
      .div(currentPayoutQuote().phpPerUnit)
      .toDecimalPlaces(7, Prisma.Decimal.ROUND_DOWN);
    expect(payslip.paidAmount!.toString()).toBe(paidAmount.toString());

    await prisma.salaryAdvance.deleteMany({ where: { employeeId: dave } });
  });

  it("round-trips money through the snapshot exactly", async () => {
    // JSON has one number type and it is a float, so the codec crosses money as
    // strings. A salary that is not representable in binary is the case that
    // catches a regression.
    const erin = await seedEmployee("Erin", "33333.33");
    const run = await previewRun(tenantId, maker, PERIOD);
    const line = await prisma.payrollRunLine.findFirstOrThrow({
      where: { runId: run.id, employeeId: erin },
    });

    const snapshot = deserializeComputation(line.computation)!;
    expect(snapshot).not.toBeNull();
    expect(snapshot.grossPhp.toString()).toBe("33333.33");
    expect(snapshot.netPhp.toString()).toBe(line.netPhp.toString());
    expect(snapshot.statutoryEmployee.every((l) => l.ruleSetVersion.startsWith("PH-"))).toBe(true);

    await prisma.payrollRunLine.deleteMany({ where: { employeeId: erin } });
    await prisma.employee.delete({ where: { id: erin } });
  });
});

describe("a stranded run can be recovered", () => {
  it("releases the run back to APPROVED when execution throws", async () => {
    // The realistic case: the fixed-capacity pool has fewer free leaves than the
    // run has employees, and createPoolBatch throws for the whole batch before
    // any deposit. Without the release the run sits in PROCESSING forever —
    // nothing can move it, and the operator's fix for a full pool is to redeploy
    // and re-run, which they could not do.
    const run = await approveRun(tenantId, checker, (await previewRun(tenantId, maker, PERIOD)).id);

    createPoolBatch.mockImplementationOnce(async () => {
      throw new Error("pool deposit failed mid-batch");
    });
    await expect(executeRun(tenantId, run.id)).rejects.toThrow(/mid-batch/);

    const after = await getRun(tenantId, run.id);
    expect(after.status).toBe("APPROVED"); // executable again
    expect(after.lines.every((l) => l.paymentId === null)).toBe(true);

    // …and the retried execution pays normally.
    const { paid } = await executeRun(tenantId, run.id);
    expect(paid).toBeGreaterThan(0);
  });

  it("reserves pool capacity only for lines it will actually pay", async () => {
    // A skipped line never reaches the rail, so counting it would refuse a run
    // that the pool would have fit.
    const frank = await seedEmployee("Frank", "12000");
    await prisma.salaryAdvance.create({
      data: { tenantId, employeeId: frank, amount: "50000", fee: "0", outstanding: "50000", status: "DISBURSED" },
    });

    const run = await approveRun(tenantId, checker, (await previewRun(tenantId, maker, PERIOD)).id);
    const view = await getRun(tenantId, run.id);
    const payableLines = view.lines.filter((l) => new D(l.netPhp).gt(0)).length;
    expect(payableLines).toBeLessThan(view.lines.length); // Frank is not payable

    poolCapacity = payableLines; // exactly enough for the lines that will pay
    await expect(executeRun(tenantId, run.id)).resolves.toBeTruthy();
    expect(assertPoolCapacity).toHaveBeenCalledWith(payableLines);

    await prisma.salaryAdvance.deleteMany({ where: { employeeId: frank } });
    await prisma.payrollRunLine.deleteMany({ where: { employeeId: frank } });
    await prisma.employee.delete({ where: { id: frank } });
  });

  it("refuses a run larger than the pool before claiming it", async () => {
    const run = await approveRun(tenantId, checker, (await previewRun(tenantId, maker, PERIOD)).id);
    poolCapacity = 1;

    await expect(executeRun(tenantId, run.id)).rejects.toMatchObject({ status: 409 });

    // Untouched: still APPROVED, and the rail was never called.
    expect((await getRun(tenantId, run.id)).status).toBe("APPROVED");
    expect(createPoolBatch).not.toHaveBeenCalled();
  });
});

describe("retry", () => {
  it("re-pays one failed line and completes the run", async () => {
    failFor = (r) => (r.ref.includes("Bob") ? "transient rail error" : null);
    const run = await approveRun(tenantId, checker, (await previewRun(tenantId, maker, PERIOD)).id);
    const { run: partial } = await executeRun(tenantId, run.id);
    expect(partial.status).toBe("PARTIALLY_FAILED");

    failFor = () => null;
    const bobLine = partial.lines.find((l) => l.employeeName === "Bob")!;
    const after = await retryLine(tenantId, run.id, bobLine.id);

    expect(after.status).toBe("COMPLETED");
    const retried = after.lines.find((l) => l.id === bobLine.id)!;
    expect(retried.status).toBe("PAID");
    expect(retried.paymentId).not.toBeNull();
    expect(retried.failureReason).toBeNull();
  });

  it("refuses to retry a line that already paid", async () => {
    const run = await approveRun(tenantId, checker, (await previewRun(tenantId, maker, PERIOD)).id);
    const { run: done } = await executeRun(tenantId, run.id);
    const paidLine = done.lines.find((l) => l.status === "PAID")!;

    await expect(retryLine(tenantId, run.id, paidLine.id)).rejects.toMatchObject({ status: 409 });
  });

  it("leaves the line FAILED when the retry also fails", async () => {
    failFor = (r) => (r.ref.includes("Bob") ? "still broken" : null);
    const run = await approveRun(tenantId, checker, (await previewRun(tenantId, maker, PERIOD)).id);
    const { run: partial } = await executeRun(tenantId, run.id);
    const bobLine = partial.lines.find((l) => l.employeeName === "Bob")!;

    await expect(retryLine(tenantId, run.id, bobLine.id)).rejects.toMatchObject({ status: 502 });

    const after = await getRun(tenantId, run.id);
    const stillFailed = after.lines.find((l) => l.id === bobLine.id)!;
    expect(stillFailed.status).toBe("FAILED");
    expect(stillFailed.paymentId).toBeNull();
  });

  it("cannot pay twice when two retries race", async () => {
    // Read-then-write would let both retries see FAILED, both pay, and leave the
    // second payment real, funded and orphaned — no line references it, so
    // nothing in the run's view would ever show it.
    failFor = (r) => (r.ref.includes("Bob") ? "transient rail error" : null);
    const run = await approveRun(tenantId, checker, (await previewRun(tenantId, maker, PERIOD)).id);
    const { run: partial } = await executeRun(tenantId, run.id);
    const bobLine = partial.lines.find((l) => l.employeeName === "Bob")!;

    failFor = () => null;
    createPoolBatch.mockClear();
    const outcomes = await Promise.allSettled([
      retryLine(tenantId, run.id, bobLine.id),
      retryLine(tenantId, run.id, bobLine.id),
    ]);

    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((o) => o.status === "rejected")).toHaveLength(1);
    // The decisive assertion: the rail was asked to move money exactly once.
    expect(createPoolBatch).toHaveBeenCalledTimes(1);

    const after = await getRun(tenantId, run.id);
    expect(after.lines.find((l) => l.id === bobLine.id)!.status).toBe("PAID");
  });

  it("releases the line back to FAILED when the retry throws", async () => {
    // Without the release the line stays PENDING forever: retryLine requires
    // FAILED to claim, and executeRun only runs on an APPROVED run, which this
    // one no longer is. That employee's pay would need a manual UPDATE.
    failFor = (r) => (r.ref.includes("Bob") ? "transient rail error" : null);
    const run = await approveRun(tenantId, checker, (await previewRun(tenantId, maker, PERIOD)).id);
    const { run: partial } = await executeRun(tenantId, run.id);
    const bobLine = partial.lines.find((l) => l.employeeName === "Bob")!;

    failFor = () => null;
    createPoolBatch.mockImplementationOnce(async () => {
      throw new Error("pool deposit blew up mid-retry");
    });
    await expect(retryLine(tenantId, run.id, bobLine.id)).rejects.toThrow(/mid-retry/);

    const released = (await getRun(tenantId, run.id)).lines.find((l) => l.id === bobLine.id)!;
    expect(released.status).toBe("FAILED"); // retryable again, not stranded
    expect(released.paymentId).toBeNull();

    // …and the next retry works.
    const after = await retryLine(tenantId, run.id, bobLine.id);
    expect(after.lines.find((l) => l.id === bobLine.id)!.status).toBe("PAID");
  });

  it("refuses a retry against a full pool before claiming the line", async () => {
    failFor = (r) => (r.ref.includes("Bob") ? "transient rail error" : null);
    const run = await approveRun(tenantId, checker, (await previewRun(tenantId, maker, PERIOD)).id);
    const { run: partial } = await executeRun(tenantId, run.id);
    const bobLine = partial.lines.find((l) => l.employeeName === "Bob")!;

    poolCapacity = 0;
    createPoolBatch.mockClear();
    await expect(retryLine(tenantId, run.id, bobLine.id)).rejects.toMatchObject({ status: 409 });

    // Untouched: still FAILED, and the rail was never called.
    const untouched = (await getRun(tenantId, run.id)).lines.find((l) => l.id === bobLine.id)!;
    expect(untouched.status).toBe("FAILED");
    expect(createPoolBatch).not.toHaveBeenCalled();
  });

  it("refuses a line id from another run", async () => {
    const a = await previewRun(tenantId, maker, PERIOD);
    const b = await previewRun(tenantId, maker, PERIOD);
    await expect(retryLine(tenantId, a.id, b.lines[0]!.id)).rejects.toMatchObject({ status: 404 });
  });
});
