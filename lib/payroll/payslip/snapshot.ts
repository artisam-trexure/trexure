import "server-only";

import { prisma } from "@/lib/db";
import { Prisma } from "@/lib/generated/prisma/client";
import { AppError } from "@/lib/http/problem";
import type { PayslipComputation } from "../compute/payslip";

/**
 * Payslip snapshots (#231).
 *
 * `Receipt` is a PAYMENT receipt — corridor, FX, legs. A payslip is a different
 * document with a different owner: gross → deductions → net, for a period, for
 * an employee.
 *
 * **Written once, never recomputed.** The computation (#230) is a pure function
 * of the rule sets in force at the time, and those change — annually, sometimes
 * retroactively. Recomputing a historical payslip would silently restate what
 * someone was paid. So this module writes, and never updates: every line carries
 * the `ruleSetVersion` that produced it, and the row is the record.
 *
 * The employer share is stored on its own line kind with its own column
 * (`employerAmountPhp`), so no sum over `amountPhp` can pick it up by accident.
 */

const D = Prisma.Decimal;
type Decimal = Prisma.Decimal;

/**
 * What actually moved, when pay settles in stablecoin.
 *
 * All four fields travel together. A held amount without the rate that produced
 * it cannot be reconciled later, and a rate without an `asOf` cannot be checked
 * against the market — so the type makes them one thing rather than four
 * optional columns that a caller can half-fill.
 */
export type FxSnapshot = {
  asset: string;
  amount: Decimal;
  rate: Decimal;
  asOf: Date;
};

export type PayslipView = {
  id: string;
  employeeId: string;
  periodStart: string;
  periodEnd: string;
  grossPhp: string;
  deductionsPhp: string;
  netPhp: string;
  employerCostPhp: string;
  paidAsset: string | null;
  paidAmount: string | null;
  fxRate: string | null;
  fxAsOf: string | null;
  lines: {
    kind: "EARNING" | "STATUTORY_EE" | "STATUTORY_ER" | "TAX" | "POST_TAX";
    label: string;
    amountPhp: string;
    employerAmountPhp: string | null;
    ruleSetVersion: string | null;
  }[];
};

type LineInput = {
  kind: "EARNING" | "STATUTORY_EE" | "STATUTORY_ER" | "TAX" | "POST_TAX";
  label: string;
  amountPhp: Decimal;
  employerAmountPhp?: Decimal;
  ruleSetVersion?: string | null;
};

/**
 * Flatten a computation into payslip lines, in the order they read on the
 * document: what was earned, what was withheld, what the employer owes on top.
 */
export function linesFor(computation: PayslipComputation): LineInput[] {
  const lines: LineInput[] = [];

  for (const e of computation.earnings) {
    lines.push({ kind: "EARNING", label: e.label, amountPhp: e.amountPhp });
  }
  for (const s of computation.statutoryEmployee) {
    lines.push({
      kind: "STATUTORY_EE",
      label: s.kind,
      amountPhp: s.amountPhp,
      ruleSetVersion: s.ruleSetVersion,
    });
  }
  if (computation.withholdingTaxPhp.gt(0)) {
    lines.push({
      kind: "TAX",
      label: "Withholding tax",
      amountPhp: computation.withholdingTaxPhp,
      ruleSetVersion: computation.withholdingTaxRuleSetVersion,
    });
  }
  for (const d of computation.postTaxDeductions) {
    lines.push({ kind: "POST_TAX", label: d.label, amountPhp: d.amountPhp });
  }
  for (const s of computation.statutoryEmployer) {
    lines.push({
      kind: "STATUTORY_ER",
      label: s.kind,
      // Zero in the employee column: an employer line must never contribute to
      // a deductions total, whatever sums over it later.
      amountPhp: new D(0),
      employerAmountPhp: s.amountPhp.plus(s.employerEcPhp),
      ruleSetVersion: s.ruleSetVersion,
    });
  }

  return lines;
}

/**
 * Write the payslip for one computation.
 *
 * Idempotent per run line: a run that retries a payout must not mint a second
 * payslip for the same line, which the `@@unique` on `runLineId` enforces and
 * this turns into a 409 rather than a Prisma error.
 *
 * There is deliberately NO uniqueness on `(tenantId, employeeId, periodStart)`.
 * A separate 13th-month or off-cycle run legitimately issues a second payslip
 * for a period the monthly run already covered, and a constraint would forbid
 * it. The cost is that a caller issuing a payslip twice outside a run gets two,
 * and `ytdTotals` sums stored payslips — so de-duplicating a same-period reissue
 * is the caller's job, which for the normal path means the run line above.
 */
export async function createPayslip(args: {
  tenantId: string;
  employeeId: string;
  period: { start: Date; end: Date };
  computation: PayslipComputation;
  runLineId?: string;
  fx?: FxSnapshot;
}): Promise<PayslipView> {
  const { tenantId, employeeId, period, computation, runLineId, fx } = args;

  try {
    const created = await prisma.payslip.create({
      data: {
        tenantId,
        employeeId,
        runLineId: runLineId ?? null,
        periodStart: period.start,
        periodEnd: period.end,
        grossPhp: computation.grossPhp,
        deductionsPhp: computation.deductionsPhp,
        netPhp: computation.netPhp,
        employerCostPhp: computation.employerCostPhp,
        paidAsset: fx?.asset ?? null,
        paidAmount: fx?.amount ?? null,
        fxRate: fx?.rate ?? null,
        fxAsOf: fx?.asOf ?? null,
        lines: {
          create: linesFor(computation).map((l, i) => ({
            tenantId,
            kind: l.kind,
            label: l.label,
            amountPhp: l.amountPhp,
            employerAmountPhp: l.employerAmountPhp ?? null,
            ruleSetVersion: l.ruleSetVersion ?? null,
            sortOrder: i,
          })),
        },
      },
      include: { lines: { orderBy: { sortOrder: "asc" } } },
    });
    return view(created);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      throw new AppError(409, "Payslip exists", "A payslip has already been issued for this payroll line.");
    }
    throw e;
  }
}

/** One employee's payslips, newest period first. */
export async function listPayslips(tenantId: string, employeeId: string): Promise<PayslipView[]> {
  const rows = await prisma.payslip.findMany({
    where: { tenantId, employeeId },
    orderBy: { periodStart: "desc" },
    include: { lines: { orderBy: { sortOrder: "asc" } } },
  });
  return rows.map(view);
}

/** One payslip, scoped by tenant AND employee — for the employee portal (#233). */
export async function getPayslip(
  tenantId: string,
  employeeId: string,
  payslipId: string,
): Promise<PayslipView | null> {
  const row = await prisma.payslip.findFirst({
    where: { id: payslipId, tenantId, employeeId },
    include: { lines: { orderBy: { sortOrder: "asc" } } },
  });
  return row ? view(row) : null;
}

/**
 * Year-to-date totals across a calendar year.
 *
 * Summed from the stored payslips rather than recomputed: the YTD an employee
 * sees must agree with the payslips they were given, even where a rule set has
 * changed since.
 *
 * `throughPeriodStart` bounds the sum at a pay period, and a **payslip must
 * always pass it**. On a payslip, "year to date" means cumulative *through this
 * pay period* — it is how an employee checks that twelve payslips add up to
 * their BIR 2316. Without the bound, opening January's payslip in June shows
 * June's totals on a January document, and printing it twice gives two
 * different documents. A dashboard showing "the year so far" is the one caller
 * that legitimately omits it.
 *
 * `lte`, not `lt`: a second payslip for the same period — a 13th-month or
 * off-cycle run, which #232 allows — belongs inside the total.
 */
export async function ytdTotals(
  tenantId: string,
  employeeId: string,
  year: number,
  throughPeriodStart?: Date,
): Promise<{ grossPhp: Decimal; deductionsPhp: Decimal; netPhp: Decimal }> {
  const agg = await prisma.payslip.aggregate({
    where: {
      tenantId,
      employeeId,
      periodStart: {
        gte: new Date(Date.UTC(year, 0, 1)),
        lt: new Date(Date.UTC(year + 1, 0, 1)),
        ...(throughPeriodStart ? { lte: throughPeriodStart } : {}),
      },
    },
    _sum: { grossPhp: true, deductionsPhp: true, netPhp: true },
  });
  return {
    grossPhp: agg._sum.grossPhp ?? new D(0),
    deductionsPhp: agg._sum.deductionsPhp ?? new D(0),
    netPhp: agg._sum.netPhp ?? new D(0),
  };
}

type PayslipRow = Prisma.PayslipGetPayload<{ include: { lines: true } }>;

function view(row: PayslipRow): PayslipView {
  return {
    id: row.id,
    employeeId: row.employeeId,
    periodStart: row.periodStart.toISOString(),
    periodEnd: row.periodEnd.toISOString(),
    grossPhp: row.grossPhp.toString(),
    deductionsPhp: row.deductionsPhp.toString(),
    netPhp: row.netPhp.toString(),
    employerCostPhp: row.employerCostPhp.toString(),
    paidAsset: row.paidAsset,
    paidAmount: row.paidAmount?.toString() ?? null,
    fxRate: row.fxRate?.toString() ?? null,
    fxAsOf: row.fxAsOf?.toISOString() ?? null,
    lines: row.lines
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((l) => ({
        kind: l.kind,
        label: l.label,
        amountPhp: l.amountPhp.toString(),
        employerAmountPhp: l.employerAmountPhp?.toString() ?? null,
        ruleSetVersion: l.ruleSetVersion,
      })),
  };
}
