import "server-only";

import { prisma, forTenant } from "@/lib/db";
import { Prisma } from "@/lib/generated/prisma/client";
import type { PayrollRunStatus, StatutoryKind } from "@/lib/generated/prisma/client";
import { AppError } from "@/lib/http/problem";
import { logger } from "@/lib/log";
import { quoteFxRate } from "@/lib/fx";
import { createPoolBatch } from "@/lib/pool/batch";
import { assertPoolCapacity } from "@/lib/pool/service";
import { requireRuleSet, type ResolvedRuleSet } from "../statutory/rules";
import { computePayslip, type PayslipComputation, type PostTaxDeductionLine } from "../compute/payslip";
import { earningsForPeriod } from "../compute/package-earnings";
import { createPayslip } from "../payslip/snapshot";
import { accrueLiabilities, periodKey } from "../payslip/liability";
import { serializeComputation, deserializeComputation, asJson } from "./snapshot-codec";

/**
 * The payroll run lifecycle (#232): preview → approve → execute → retry.
 *
 * This is where the money actually moves, so the shape is dual control plus
 * per-line recovery:
 *
 * - **Nothing leaves the system in DRAFT.** A preview can be recomputed as often
 *   as you like; recomputing replaces the lines.
 * - **Approval is maker-checker** — the approver must not be the creator, which
 *   the database cannot express, so `approveRun` enforces it.
 * - **Execution is per line.** One bad payout marks its own line FAILED and the
 *   run continues; the run lands PARTIALLY_FAILED and that line is individually
 *   retryable. A failing employee must never strand everyone else's pay.
 * - **Executing twice does not double-pay.** Two guards, not one: the run must
 *   be APPROVED to start (so a second call finds PROCESSING or a terminal state
 *   and is refused), and every line with a `paymentId` is skipped even if it is
 *   somehow reached again. Retrying a line claims it the same way.
 * - **Approval freezes the payslip, not just the total.** The full itemised
 *   computation is stored on the line at preview and handed to `createPayslip`
 *   unchanged at payout. Recomputing at settlement would let a package edited —
 *   or an advance disbursed — between approval and payday put a different
 *   payslip in front of the employee than the amount that actually left.
 *
 * Payouts go through the existing `createPoolBatch` spine — the same path the
 * salary-advance payout already uses. There is no second settlement mechanism
 * here, only a caller of the first.
 */

const D = Prisma.Decimal;
type Decimal = Prisma.Decimal;

/** The corridor payroll settles over: net PHP paid out as XLM through the pool. */
const PAYOUT_ASSET = "XLM";
const JURISDICTION = "PH";
const KINDS: StatutoryKind[] = ["SSS", "PHILHEALTH", "PAGIBIG", "WITHHOLDING_TAX"];

export type RunPeriod = { periodStart: Date; periodEnd: Date; payDate: Date };

export type RunLineView = {
  id: string;
  employeeId: string;
  employeeName: string;
  grossPhp: string;
  deductionsPhp: string;
  netPhp: string;
  status: "PENDING" | "PAID" | "FAILED" | "SKIPPED";
  paymentId: string | null;
  failureReason: string | null;
};

export type RunView = {
  id: string;
  status: PayrollRunStatus;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  createdByUserId: string;
  approvedByUserId: string | null;
  approvedAt: string | null;
  batchId: string | null;
  totals: { grossPhp: string; deductionsPhp: string; netPhp: string };
  lines: RunLineView[];
};

/**
 * PHP per unit of the payout asset, with the moment it was quoted.
 *
 * Taken once per execution and snapshotted onto every payslip and liability it
 * produces, rather than re-quoted per line: two employees in the same run being
 * converted at different rates is a reconciliation problem nobody asked for.
 */
export type PayoutQuote = { asset: string; phpPerUnit: Decimal; asOf: Date };

export function currentPayoutQuote(asOf: Date = new Date()): PayoutQuote {
  const rate = quoteFxRate(PAYOUT_ASSET, "PHP");
  if (!rate) {
    throw new AppError(503, "No FX quote", `No ${PAYOUT_ASSET}/PHP quote is available; payroll cannot be paid out.`);
  }
  return { asset: PAYOUT_ASSET, phpPerUnit: new D(rate), asOf };
}

/** Net PHP → the payout asset, rounded down to 7dp (Stellar's precision). */
function toPayoutAmount(netPhp: Decimal, quote: PayoutQuote): Decimal {
  return netPhp.div(quote.phpPerUnit).toDecimalPlaces(7, Prisma.Decimal.ROUND_DOWN);
}

/**
 * Preview a run: compute every eligible employee's payslip and persist the
 * lines as a DRAFT.
 *
 * Recomputing a DRAFT replaces its lines — a preview is a view of the current
 * facts, and stale lines from an earlier attempt would be worse than none. Any
 * other status refuses: once a run is approved its numbers are what was
 * approved.
 */
export async function previewRun(
  tenantId: string,
  createdByUserId: string,
  period: RunPeriod,
  existingRunId?: string,
): Promise<RunView> {
  if (period.periodEnd < period.periodStart) {
    throw new AppError(400, "Invalid period", "The period ends before it starts.");
  }

  const db = forTenant(tenantId);
  const ruleSets = await resolveRuleSets(period.periodEnd);

  let runId = existingRunId;
  if (runId) {
    const existing = await db.payrollRun.findFirst({ where: { id: runId } });
    if (!existing) throw new AppError(404, "Not found", "No such payroll run.");
    if (existing.status !== "DRAFT") {
      throw new AppError(409, "Not a draft", `A ${existing.status} run cannot be recomputed.`);
    }
    await db.payrollRunLine.deleteMany({ where: { runId } });
  } else {
    const created = await db.payrollRun.create({
      data: {
        tenantId,
        periodStart: period.periodStart,
        periodEnd: period.periodEnd,
        payDate: period.payDate,
        createdByUserId,
      } as unknown as Prisma.PayrollRunUncheckedCreateInput,
    });
    runId = created.id;
  }

  const employees = await eligibleEmployees(tenantId, period);
  for (const employee of employees) {
    const computation = await computeFor(tenantId, employee, period, ruleSets);
    await db.payrollRunLine.create({
      data: {
        tenantId,
        runId,
        employeeId: employee.id,
        grossPhp: computation.grossPhp,
        deductionsPhp: computation.deductionsPhp,
        netPhp: computation.netPhp,
        // The three columns above are this snapshot's totals; the snapshot is
        // everything behind them, and it is what the payslip is written from.
        computation: asJson(serializeComputation(computation)),
      } as unknown as Prisma.PayrollRunLineUncheckedCreateInput,
    });
  }

  logger.info({ runId, tenantId, lines: employees.length }, "payroll.run.preview");
  return getRun(tenantId, runId);
}

/**
 * Approve a run. Maker-checker: the approver must differ from the creator.
 *
 * Postgres cannot express "this column must differ from that one across a
 * status transition", so it is enforced here — and in the `where` of the
 * update, so two approvals racing cannot both land.
 */
export async function approveRun(
  tenantId: string,
  approvedByUserId: string,
  runId: string,
): Promise<RunView> {
  const db = forTenant(tenantId);
  const run = await db.payrollRun.findFirst({ where: { id: runId } });
  if (!run) throw new AppError(404, "Not found", "No such payroll run.");

  if (run.status !== "DRAFT" && run.status !== "PENDING_APPROVAL") {
    throw new AppError(409, "Not approvable", `A ${run.status} run cannot be approved.`);
  }
  if (run.createdByUserId === approvedByUserId) {
    throw new AppError(
      409,
      "Self-approval",
      "A payroll run must be approved by someone other than the person who created it.",
    );
  }

  const { count } = await db.payrollRun.updateMany({
    // Status in the where: a concurrent approval or execution cannot be
    // overwritten by this one.
    where: { id: runId, status: { in: ["DRAFT", "PENDING_APPROVAL"] } },
    data: { status: "APPROVED", approvedByUserId, approvedAt: new Date() },
  });
  if (count === 0) throw new AppError(409, "Not approvable", "The run changed state; reload and try again.");

  logger.info({ runId, tenantId, approvedByUserId }, "payroll.run.approve");
  return getRun(tenantId, runId);
}

export type ExecuteResult = { run: RunView; paid: number; failed: number };

/**
 * Execute an approved run.
 *
 * The APPROVED → PROCESSING transition is a conditional update, which is the
 * idempotency guard: a second concurrent call finds the run already PROCESSING
 * and is refused rather than paying everyone twice. Lines that already carry a
 * `paymentId` are skipped regardless, so even a resumed execution cannot
 * double-pay one.
 */
export async function executeRun(
  tenantId: string,
  runId: string,
  quote: PayoutQuote = currentPayoutQuote(),
): Promise<ExecuteResult> {
  const db = forTenant(tenantId);

  // Checked BEFORE the run is claimed, so the common failure — a fixed-capacity
  // pool with fewer free leaves than the run has employees — is a clean 409 on
  // an untouched APPROVED run rather than something the operator has to recover
  // a stranded PROCESSING run from.
  // `netPhp: { gt: 0 }` matches the `payable` filter below exactly: a line with
  // nothing to disburse never reaches the rail, so reserving a pool leaf for it
  // would refuse runs a pool would actually have fit.
  const payableCount = await db.payrollRunLine.count({
    where: { runId, paymentId: null, status: { in: ["PENDING", "FAILED"] }, netPhp: { gt: 0 } },
  });
  if (payableCount > 0) await assertPoolCapacity(payableCount);

  const claimed = await db.payrollRun.updateMany({
    where: { id: runId, status: "APPROVED" },
    data: { status: "PROCESSING" },
  });
  if (claimed.count === 0) {
    const run = await db.payrollRun.findFirst({ where: { id: runId } });
    if (!run) throw new AppError(404, "Not found", "No such payroll run.");
    throw new AppError(409, "Not executable", `A ${run.status} run cannot be executed; only APPROVED runs can.`);
  }

  // Everything after the claim runs inside `settleOrRelease`: if it throws, the
  // run goes back to APPROVED instead of sitting in PROCESSING forever, which
  // nothing else can move it out of. Safe because of the second idempotency
  // guard — a line that already carries a `paymentId` is skipped — so releasing
  // the claim cannot double-pay on the retried execution.
  return settleOrRelease(tenantId, runId, () => runExecution(tenantId, runId, quote));
}

async function settleOrRelease(
  tenantId: string,
  runId: string,
  body: () => Promise<ExecuteResult>,
): Promise<ExecuteResult> {
  try {
    return await body();
  } catch (e) {
    await forTenant(tenantId).payrollRun.updateMany({
      where: { id: runId, status: "PROCESSING" },
      data: { status: "APPROVED" },
    });
    logger.error({ err: e, runId, tenantId }, "payroll.run.execute failed; run released back to APPROVED");
    throw e;
  }
}

async function runExecution(
  tenantId: string,
  runId: string,
  quote: PayoutQuote,
): Promise<ExecuteResult> {
  const db = forTenant(tenantId);

  const run = (await db.payrollRun.findFirst({ where: { id: runId } }))!;
  const period = { periodStart: run.periodStart, periodEnd: run.periodEnd, payDate: run.payDate };

  // Only unpaid lines. A line with a paymentId has already moved money.
  const lines = await db.payrollRunLine.findMany({
    where: { runId, paymentId: null, status: { in: ["PENDING", "FAILED"] } },
    orderBy: { createdAt: "asc" },
  });

  const employees = await employeesById(
    tenantId,
    lines.map((l) => l.employeeId),
  );

  const payable = lines.filter((l) => new D(l.netPhp).gt(0));
  const unpayable = lines.filter((l) => !new D(l.netPhp).gt(0));

  // A zero or negative net is a real payslip with nothing to disburse — see
  // #230, which deliberately does not clamp. It is SKIPPED, not FAILED: there
  // is nothing to retry.
  for (const line of unpayable) {
    await db.payrollRunLine.updateMany({
      where: { id: line.id },
      data: { status: "SKIPPED", failureReason: "Net pay is not positive; nothing to disburse." },
    });
  }

  let batchId: string | null = null;
  if (payable.length > 0) {
    const batch = await createPoolBatch(tenantId, run.createdByUserId, {
      receivers: payable.map((line) => ({
        amount: toPayoutAmount(new D(line.netPhp), quote).toString(),
        ref: refFor(run, line, employees),
        ...(employees.get(line.employeeId)?.email ? { email: employees.get(line.employeeId)!.email } : {}),
      })),
    });
    batchId = batch.batchId;

    for (const [i, line] of payable.entries()) {
      const result = batch.results[i];
      const employee = employees.get(line.employeeId);

      // `createPoolBatch` pushes one result per receiver in order, so index
      // alignment holds — but it is positional and undocumented, and getting it
      // wrong records a payment against the wrong employee. The ref is carried
      // through the rail, so checking it turns a future reordering into a loud
      // failure instead of misattributed money.
      if (result && result.ok && result.ref !== refFor(run, line, employees)) {
        // The payment has already been made by this point, so it is orphaned by
        // refusing it — deliberately, because misattributed money is worse than
        // an unreferenced payment an operator can find. `payroll.payout.misaligned`
        // is the string to search for when that reconciliation happens.
        logger.error(
          {
            tenantId,
            runId,
            lineId: line.id,
            index: i,
            gotRef: result.ref,
            expectedRef: refFor(run, line, employees),
            orphanedPaymentId: result.paymentId,
          },
          "payroll.payout.misaligned",
        );
        throw new AppError(
          500,
          "Payout misaligned",
          `A payout result did not match the line it was for; it has NOT been recorded. Search the logs for payroll.payout.misaligned and reconcile payment ${result.paymentId}.`,
        );
      }

      if (!result || !result.ok) {
        await db.payrollRunLine.updateMany({
          where: { id: line.id },
          // Truncated: a provider message is not a place to store a novel, and
          // the full error is already in the logs.
          data: { status: "FAILED", failureReason: (result?.error ?? "Payout failed").slice(0, 500) },
        });
        continue;
      }

      await db.payrollRunLine.updateMany({
        where: { id: line.id, paymentId: null },
        data: { status: "PAID", paymentId: result.paymentId, failureReason: null },
      });

      // The payslip and the liability are written AFTER the payout, so a run
      // that dies mid-flight never leaves a payslip for money that did not move.
      if (employee) {
        await recordSettlement({
          tenantId,
          employeeId: employee.id,
          period,
          line: { id: line.id, netPhp: new D(line.netPhp), computation: line.computation },
          quote,
        });
      }
    }
  }

  const finalStatus = await settleRunStatus(tenantId, runId);
  if (batchId) {
    await db.payrollRun.updateMany({ where: { id: runId }, data: { batchId } });
  }

  const view = await getRun(tenantId, runId);
  const paid = view.lines.filter((l) => l.status === "PAID").length;
  const failed = view.lines.filter((l) => l.status === "FAILED").length;
  logger.info({ runId, tenantId, paid, failed, status: finalStatus }, "payroll.run.execute");

  return { run: view, paid, failed };
}

/**
 * Retry one failed line.
 *
 * A retry is a one-row batch through the same spine, which means it gets its
 * own `PaymentBatch` — the run's `batchId` stays pointing at the batch that
 * carried the bulk of it. That is the honest record: the retry really was a
 * separate settlement.
 */
export async function retryLine(
  tenantId: string,
  runId: string,
  lineId: string,
  quote: PayoutQuote = currentPayoutQuote(),
): Promise<RunView> {
  const db = forTenant(tenantId);

  const run = await db.payrollRun.findFirst({ where: { id: runId } });
  if (!run) throw new AppError(404, "Not found", "No such payroll run.");

  const line = await db.payrollRunLine.findFirst({ where: { id: lineId, runId } });
  if (!line) throw new AppError(404, "Not found", "No such line on this run.");

  // Same pre-check as `executeRun`, for the same reason: retrying against a
  // full pool is a plausible thing to do — it is exactly when payouts fail in
  // the first place — and it should be a clean 409 on an untouched FAILED line
  // rather than something the release path below has to catch.
  await assertPoolCapacity(1);

  // Claim the line the same way every other transition here is claimed. A
  // read-then-write would let two concurrent retries both see FAILED, both pay,
  // and leave the second payment real, funded and orphaned — no line references
  // it, so nothing in the run's view would ever show it. Moving to PENDING also
  // takes it out of `executeRun`'s FAILED selection while the payout is in
  // flight.
  const claimed = await db.payrollRunLine.updateMany({
    where: { id: lineId, runId, status: "FAILED", paymentId: null },
    data: { status: "PENDING", failureReason: null },
  });
  if (claimed.count === 0) {
    throw new AppError(
      409,
      "Not retryable",
      `Only a FAILED line with no payment can be retried; this one is ${line.status}.`,
    );
  }

  // Everything after the claim runs inside `releaseLineOnThrow`. Without it a
  // throw between the claim and the outcome leaves the line PENDING forever:
  // `retryLine` requires FAILED to claim, and `executeRun` only runs on an
  // APPROVED run, which this one no longer is. That is the same dead end
  // `settleOrRelease` eliminates for the run, one level down.
  return releaseLineOnThrow(tenantId, lineId, async () => {
    const employee = (await employeesById(tenantId, [line.employeeId])).get(line.employeeId);
    if (!employee) throw new AppError(404, "Not found", "The employee on this line no longer exists.");

    return payRetriedLine({ tenantId, run, line, lineId, employee, quote });
  });
}

/**
 * Put a claimed line back to FAILED if the retry throws.
 *
 * `paymentId: null` in the `where` is what makes this safe: a line that got as
 * far as recording a payment is never dragged back to FAILED.
 */
async function releaseLineOnThrow(
  tenantId: string,
  lineId: string,
  body: () => Promise<RunView>,
): Promise<RunView> {
  try {
    return await body();
  } catch (e) {
    await forTenant(tenantId).payrollRunLine.updateMany({
      where: { id: lineId, paymentId: null, status: "PENDING" },
      data: {
        status: "FAILED",
        failureReason: (e instanceof Error ? e.message : "Retry failed").slice(0, 500),
      },
    });
    logger.error({ err: e, lineId, tenantId }, "payroll.run.line.retry failed; line released back to FAILED");
    throw e;
  }
}

async function payRetriedLine(args: {
  tenantId: string;
  run: { id: string; createdByUserId: string; periodStart: Date; periodEnd: Date; payDate: Date };
  line: { netPhp: Prisma.Decimal; computation: Prisma.JsonValue | null };
  lineId: string;
  employee: { id: string; name: string; email: string };
  quote: PayoutQuote;
}): Promise<RunView> {
  const { tenantId, run, line, lineId, employee, quote } = args;
  const db = forTenant(tenantId);

  const batch = await createPoolBatch(tenantId, run.createdByUserId, {
    receivers: [
      {
        amount: toPayoutAmount(new D(line.netPhp), quote).toString(),
        ref: `Payroll ${periodKey(run.periodStart)} — ${employee.name} (retry)`,
        ...(employee.email ? { email: employee.email } : {}),
      },
    ],
  });

  const result = batch.results[0];
  if (!result || !result.ok) {
    // Back to FAILED — the claim is released so the line stays retryable.
    await db.payrollRunLine.updateMany({
      where: { id: lineId, paymentId: null },
      data: { status: "FAILED", failureReason: (result?.error ?? "Payout failed").slice(0, 500) },
    });
    throw new AppError(502, "Payout failed", "The retry did not go through; the line is still FAILED.");
  }

  await db.payrollRunLine.updateMany({
    where: { id: lineId, paymentId: null },
    data: { status: "PAID", paymentId: result.paymentId, failureReason: null },
  });

  await recordSettlement({
    tenantId,
    employeeId: employee.id,
    period: { periodStart: run.periodStart, periodEnd: run.periodEnd, payDate: run.payDate },
    line: { id: lineId, netPhp: new D(line.netPhp), computation: line.computation },
    quote,
  });

  await settleRunStatus(tenantId, run.id);
  logger.info({ runId: run.id, lineId, tenantId }, "payroll.run.line.retry");
  return getRun(tenantId, run.id);
}

/** One run with its lines, tenant-scoped. */
export async function getRun(tenantId: string, runId: string): Promise<RunView> {
  const db = forTenant(tenantId);
  const run = await db.payrollRun.findFirst({
    where: { id: runId },
    include: { lines: { orderBy: { createdAt: "asc" } } },
  });
  if (!run) throw new AppError(404, "Not found", "No such payroll run.");

  const employees = await employeesById(
    tenantId,
    run.lines.map((l) => l.employeeId),
  );

  const totals = run.lines.reduce(
    (acc, l) => ({
      grossPhp: acc.grossPhp.plus(l.grossPhp),
      deductionsPhp: acc.deductionsPhp.plus(l.deductionsPhp),
      netPhp: acc.netPhp.plus(l.netPhp),
    }),
    { grossPhp: new D(0), deductionsPhp: new D(0), netPhp: new D(0) },
  );

  return {
    id: run.id,
    status: run.status,
    periodStart: run.periodStart.toISOString(),
    periodEnd: run.periodEnd.toISOString(),
    payDate: run.payDate.toISOString(),
    createdByUserId: run.createdByUserId,
    approvedByUserId: run.approvedByUserId,
    approvedAt: run.approvedAt?.toISOString() ?? null,
    batchId: run.batchId,
    totals: {
      grossPhp: totals.grossPhp.toString(),
      deductionsPhp: totals.deductionsPhp.toString(),
      netPhp: totals.netPhp.toString(),
    },
    lines: run.lines.map((l) => ({
      id: l.id,
      employeeId: l.employeeId,
      employeeName: employees.get(l.employeeId)?.name ?? "(removed)",
      grossPhp: l.grossPhp.toString(),
      deductionsPhp: l.deductionsPhp.toString(),
      netPhp: l.netPhp.toString(),
      status: l.status,
      paymentId: l.paymentId,
      failureReason: l.failureReason,
    })),
  };
}

/** Runs for a tenant, newest period first. */
export async function listRuns(tenantId: string): Promise<RunView[]> {
  const db = forTenant(tenantId);
  const runs = await db.payrollRun.findMany({ orderBy: { periodStart: "desc" }, select: { id: true } });
  return Promise.all(runs.map((r) => getRun(tenantId, r.id)));
}

// --- internals -------------------------------------------------------------

/** The payout reference for a line — built once so the pay path and the check agree. */
function refFor(
  run: { periodStart: Date },
  line: { employeeId: string },
  employees: Map<string, { name: string }>,
): string {
  return `Payroll ${periodKey(run.periodStart)} — ${employees.get(line.employeeId)?.name ?? line.employeeId}`;
}

type EligibleEmployee = {
  id: string;
  name: string;
  email: string;
  items: {
    type: "BASE_SALARY" | "BONUS" | "ALLOWANCE" | "BENEFIT_NON_MONETARY";
    label: string;
    amount: Prisma.Decimal | null;
    cadence: "MONTHLY" | "ANNUAL" | "ONE_OFF";
  }[];
};

/** The rule sets in force at the END of the period — one resolve, not one per employee. */
async function resolveRuleSets(asOf: Date): Promise<ResolvedRuleSet[]> {
  return Promise.all(KINDS.map((kind) => requireRuleSet(JURISDICTION, kind, asOf)));
}

/**
 * Active employees with a compensation package in force for the period.
 *
 * An employee with no current package is not in the run at all rather than a
 * zero line: a payslip for ₱0 looks like a decision, and a missing employee
 * looks like the configuration gap it is.
 */
async function eligibleEmployees(tenantId: string, period: RunPeriod): Promise<EligibleEmployee[]> {
  const rows = await forTenant(tenantId).employee.findMany({
    where: { status: "ACTIVE" },
    include: {
      packages: {
        where: { supersededAt: null, effectiveFrom: { lte: period.periodEnd } },
        orderBy: { effectiveFrom: "desc" },
        take: 1,
        include: { items: { orderBy: { createdAt: "asc" } } },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  return rows
    .filter((e) => e.packages.length > 0)
    .map((e) => ({
      id: e.id,
      name: e.name,
      email: e.email,
      items: e.packages[0]!.items.map((i) => ({
        type: i.type,
        label: i.label,
        amount: i.amount,
        cadence: i.cadence,
      })),
    }));
}

async function employeesById(
  tenantId: string,
  ids: string[],
): Promise<Map<string, { id: string; name: string; email: string }>> {
  if (ids.length === 0) return new Map();
  const rows = await forTenant(tenantId).employee.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, name: true, email: true },
  });
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * Outstanding salary advances become post-tax deductions (#134 → #230).
 *
 * Capped at the employee's own outstanding balance, and the run does not decide
 * what happens when the repayment exceeds net — #230 returns a negative net and
 * this module turns that into a SKIPPED line rather than a payout.
 */
async function postTaxFor(tenantId: string, employeeId: string): Promise<PostTaxDeductionLine[]> {
  const advances = await forTenant(tenantId).salaryAdvance.findMany({
    where: { employeeId, status: "DISBURSED", outstanding: { gt: 0 } },
    orderBy: { createdAt: "asc" },
  });
  return advances.map((a) => ({
    label: "Salary advance repayment",
    amountPhp: a.outstanding,
    sourceId: a.id,
  }));
}

async function computeFor(
  tenantId: string,
  employee: EligibleEmployee,
  period: RunPeriod,
  ruleSets: ResolvedRuleSet[],
): Promise<PayslipComputation> {
  const earnings = earningsForPeriod(employee.items);
  const postTax = await postTaxFor(tenantId, employee.id);
  return computePayslip(earnings, ruleSets, { start: period.periodStart, end: period.periodEnd }, postTax);
}

/**
 * Write the payslip and accrue the statutory liability for one settled line.
 *
 * The computation comes from the LINE — frozen at preview, unchanged by
 * approval — not from a fresh calculation. Recomputing here would read the
 * employee's current package and current outstanding advances, which is a
 * different view of the world than the one the approved amount came from: a
 * package edited or an advance disbursed in between would put a `netPhp` on the
 * payslip that disagrees with the `paidAmount` printed beside it.
 *
 * Best-effort by design: the money has already moved, and a failure to write
 * the paperwork must not roll that back or mark a paid line as failed. It is
 * logged loudly so it can be reconciled.
 */
async function recordSettlement(args: {
  tenantId: string;
  employeeId: string;
  period: RunPeriod;
  line: { id: string; netPhp: Decimal; computation: Prisma.JsonValue | null };
  quote: PayoutQuote;
}): Promise<void> {
  const { tenantId, employeeId, period, line, quote } = args;

  try {
    const computation = deserializeComputation(line.computation);
    if (!computation) {
      // A line written before this column existed, or one whose snapshot is
      // unreadable. The payout stands; the paperwork is a reconciliation item
      // rather than something to guess at from today's package.
      logger.error({ tenantId, lineId: line.id }, "payroll line has no readable computation; payslip not written");
      return;
    }

    // The snapshot's own total must agree with the column that was paid. They
    // are written together at preview, so a disagreement means one of them was
    // edited afterwards — which is worth refusing to paper over.
    if (!computation.netPhp.equals(line.netPhp)) {
      logger.error(
        { tenantId, lineId: line.id, snapshot: computation.netPhp.toString(), paid: line.netPhp.toString() },
        "payroll line net disagrees with its frozen computation; payslip not written",
      );
      return;
    }

    await createPayslip({
      tenantId,
      employeeId,
      period: { start: period.periodStart, end: period.periodEnd },
      computation,
      runLineId: line.id,
      fx: {
        asset: quote.asset,
        amount: toPayoutAmount(line.netPhp, quote),
        rate: quote.phpPerUnit,
        asOf: quote.asOf,
      },
    });

    await accrueLiabilities({
      tenantId,
      period: periodKey(period.periodStart),
      computation,
      fx: { asset: quote.asset, rate: quote.phpPerUnit, asOf: quote.asOf },
    });
  } catch (err) {
    logger.error({ err, tenantId, lineId: line.id }, "payroll settlement paperwork failed after payout");
  }
}

/**
 * COMPLETED when nothing failed, PARTIALLY_FAILED when something did.
 *
 * A run whose lines are ALL skipped lands COMPLETED, deliberately: nothing
 * failed and nothing is outstanding, so there is nothing for an operator to act
 * on. It disbursed ₱0, which the line statuses say plainly.
 */
async function settleRunStatus(tenantId: string, runId: string): Promise<PayrollRunStatus> {
  const db = forTenant(tenantId);
  const failed = await db.payrollRunLine.count({ where: { runId, status: "FAILED" } });
  const status: PayrollRunStatus = failed > 0 ? "PARTIALLY_FAILED" : "COMPLETED";
  await db.payrollRun.updateMany({ where: { id: runId }, data: { status } });
  return status;
}
