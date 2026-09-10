import "server-only";

import { prisma } from "@/lib/db";
import { Prisma } from "@/lib/generated/prisma/client";
import type { StatutoryKind } from "@/lib/generated/prisma/client";
import type { PayslipComputation } from "../compute/payslip";

/**
 * The statutory liability ledger (#231).
 *
 * Deductions are withheld in **stablecoin** while the obligation is denominated
 * in **PHP**. Those are two different quantities and the ledger keeps them as
 * two columns:
 *
 * - `amountPhp` is AUTHORITATIVE — what is owed to the agency.
 * - `heldAmount` is what was actually withheld, at `fxRate` as of `fxAsOf`.
 *
 * Between withholding and remittance the rate moves, and the held stablecoin may
 * not cover the peso obligation. **The employer absorbs that gap.** Netting it
 * away — storing one number and deriving the other on read — would hide a real
 * loss inside a rounding-shaped difference. Reporting it is the whole point:
 * see `liabilityReport`, which returns the gap as its own field.
 *
 * When the fiat anchor lands, remittance is "convert held stablecoin → PHP, pay
 * the agency, clear the liability" — with no schema migration.
 *
 * **A remitted row is never restated.** A period accrues into one open row per
 * agency; once that row is remitted it is a record of what was actually paid,
 * and a payslip accrued afterwards — a back-dated hire, an off-cycle run, a
 * correction — opens the NEXT settlement generation instead of incrementing it.
 * Quietly adding money to a row marked REMITTED would hide the new obligation
 * from every `status = ACCRUED` query an operator uses to find what still needs
 * paying, which is the same class of mistake the payslip half of #231 exists to
 * prevent.
 */

const D = Prisma.Decimal;
type Decimal = Prisma.Decimal;

/**
 * `"2026-09"` — the period an obligation belongs to.
 *
 * The month is read in `timeZone`, which defaults to UTC. That default is safe
 * only because payroll periods are constructed as UTC-midnight dates; for a
 * caller working in local time it is actively wrong — a PH period starting at
 * midnight on 1 September is 31 August 16:00 UTC, and would file September's
 * obligations under August. Settled here rather than after the first caller
 * gets it wrong.
 */
export function periodKey(date: Date, timeZone = "UTC"): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(date);
  const year = parts.find((p) => p.type === "year")!.value;
  const month = parts.find((p) => p.type === "month")!.value;
  return `${year}-${month}`;
}

export type FxQuote = { asset: string; rate: Decimal; asOf: Date };

/**
 * What one payslip owes each agency: the employee's withheld contribution plus
 * the employer's share, because both are remitted by the employer in one
 * payment. The tax withheld is the BIR's, under `WITHHOLDING_TAX`.
 */
export function obligationsFor(computation: PayslipComputation): { kind: StatutoryKind; amountPhp: Decimal }[] {
  const byKind = new Map<StatutoryKind, Decimal>();

  const add = (kind: StatutoryKind, amount: Decimal) => {
    byKind.set(kind, (byKind.get(kind) ?? new D(0)).plus(amount));
  };

  for (const line of computation.statutoryEmployee) add(line.kind, line.amountPhp);
  for (const line of computation.statutoryEmployer) add(line.kind, line.amountPhp.plus(line.employerEcPhp));
  if (computation.withholdingTaxPhp.gt(0)) add("WITHHOLDING_TAX", computation.withholdingTaxPhp);

  return [...byKind.entries()]
    .filter(([, amountPhp]) => amountPhp.gt(0))
    .map(([kind, amountPhp]) => ({ kind, amountPhp }));
}

/**
 * Accrue one payslip's obligations into the period's ledger.
 *
 * Accumulates rather than replaces: a period has many employees, and each
 * payslip adds to the same `(tenant, period, kind)` row. The `@@unique` makes
 * that row the one place the number lives, and the increments run in a
 * transaction so a partially-accrued payroll is not a state the ledger can be
 * left in.
 *
 * `heldAmount` is derived from `amountPhp` at the quoted rate **at accrual
 * time** — that is the rate at which the stablecoin was actually set aside, and
 * re-deriving it later at a newer rate is exactly the drift this ledger exists
 * to expose.
 */
export async function accrueLiabilities(args: {
  tenantId: string;
  period: string;
  computation: PayslipComputation;
  fx: FxQuote;
}): Promise<number> {
  const { tenantId, period, computation, fx } = args;
  const obligations = obligationsFor(computation);
  if (obligations.length === 0) return 0;

  if (fx.rate.lte(0)) {
    throw new Error("FX rate must be positive to derive a held amount");
  }

  // One interactive transaction for the whole payslip: a partially-accrued
  // payroll is not a state the ledger should be able to be left in.
  //
  // Retried once on a unique violation, and retried HERE rather than inside the
  // transaction, because that is the only level where a transaction can be
  // restarted: a unique violation aborts a Postgres transaction outright
  // (`25P02` on every subsequent statement), so a catch inside it cannot
  // recover — the follow-up query throws before it can return a count. The only
  // way to lose the race is for another accrual to have just opened the
  // generation this one wanted, and the retry then finds that open row through
  // the first `updateMany` and never reaches the create.
  const attempt = async () =>
    prisma.$transaction(async (tx) => {
      for (const { kind, amountPhp } of obligations) {
        const heldAmount = amountPhp.div(fx.rate).toDecimalPlaces(8, Prisma.Decimal.ROUND_HALF_UP);
        await accrueOne(tx, { tenantId, period, kind, amountPhp, heldAmount, fx });
      }
    });

  try {
    await attempt();
  } catch (e) {
    if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") throw e;
    await attempt();
  }

  return obligations.length;
}

type Tx = Prisma.TransactionClient;

/**
 * Add one obligation to the open generation, opening a new one if the last was
 * already remitted.
 *
 * The `status: "ACCRUED"` in the `where` is what makes this safe: a settled row
 * cannot match, so it cannot be incremented. If nothing matches, the next
 * generation is created — and because `settlementSeq` is part of the unique
 * key, two concurrent accruals racing to open the same generation cannot both
 * win. The loser's unique violation propagates out of the transaction
 * deliberately: it is recovered by `accrueLiabilities` re-running the whole
 * transaction, which is the only level at which one can be restarted.
 */
async function accrueOne(
  tx: Tx,
  args: {
    tenantId: string;
    period: string;
    kind: StatutoryKind;
    amountPhp: Decimal;
    heldAmount: Decimal;
    fx: FxQuote;
  },
): Promise<void> {
  const { tenantId, period, kind, amountPhp, heldAmount, fx } = args;
  const key = { tenantId, period, kind };

  const increment = {
    amountPhp: { increment: amountPhp },
    heldAmount: { increment: heldAmount },
    // The row's rate is the LATEST accrual's — what its remaining stablecoin
    // was most recently valued at. The authoritative peso figure is the sum of
    // the accruals and does not depend on it.
    fxRate: fx.rate,
    fxAsOf: fx.asOf,
  };

  const { count } = await tx.statutoryLiability.updateMany({
    where: { ...key, status: "ACCRUED" },
    data: increment,
  });
  if (count > 0) return;

  // No open generation: either this is the first obligation of the period, or
  // the previous generation has been remitted and this is a late arrival.
  const last = await tx.statutoryLiability.findFirst({
    where: key,
    orderBy: { settlementSeq: "desc" },
    select: { settlementSeq: true },
  });
  const settlementSeq = last ? last.settlementSeq + 1 : 0;

  // Deliberately NOT caught here: a unique violation has already aborted this
  // transaction, so any recovery attempted from inside it would itself fail.
  // `accrueLiabilities` retries the whole transaction instead.
  await tx.statutoryLiability.create({
    data: {
      ...key,
      settlementSeq,
      amountPhp,
      heldAsset: fx.asset,
      heldAmount,
      fxRate: fx.rate,
      fxAsOf: fx.asOf,
    },
  });
}

export type LiabilityRow = {
  period: string;
  kind: StatutoryKind;
  /** Settlement generation: 0 is the period's first, each remittance closes one. */
  settlementSeq: number;
  /** Authoritative: what is owed, in pesos. */
  owedPhp: string;
  heldAsset: string;
  /** What was withheld, in the stablecoin. */
  heldAmount: string;
  fxRate: string;
  fxAsOf: string;
  /**
   * The held stablecoin valued at the CURRENT rate, in pesos.
   * Null when no current rate was supplied — an unknown gap must read as
   * unknown, never as zero.
   */
  heldValuePhp: string | null;
  /**
   * `heldValuePhp − owedPhp`. Negative means the held stablecoin no longer
   * covers the obligation and the employer absorbs the difference. Null when it
   * cannot be computed.
   */
  fxGapPhp: string | null;
  status: "ACCRUED" | "REMITTED";
  remittedAt: string | null;
};

/**
 * The liability report: owed in PHP, held in stablecoin, and the FX gap between
 * them — surfaced as its own column rather than folded into either side.
 *
 * `currentRate` is passed in rather than fetched, so the report is a pure
 * function of the ledger plus a quote and a caller can price the same rows at a
 * historical rate.
 */
export async function liabilityReport(args: {
  tenantId: string;
  period?: string;
  currentRate?: Decimal;
}): Promise<LiabilityRow[]> {
  const rows = await prisma.statutoryLiability.findMany({
    where: { tenantId: args.tenantId, ...(args.period ? { period: args.period } : {}) },
    orderBy: [{ period: "desc" }, { kind: "asc" }, { settlementSeq: "asc" }],
  });

  return rows.map((r) => {
    const heldValuePhp =
      args.currentRate && args.currentRate.gt(0)
        ? r.heldAmount.mul(args.currentRate).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
        : null;

    return {
      period: r.period,
      kind: r.kind,
      settlementSeq: r.settlementSeq,
      owedPhp: r.amountPhp.toString(),
      heldAsset: r.heldAsset,
      heldAmount: r.heldAmount.toString(),
      fxRate: r.fxRate.toString(),
      fxAsOf: r.fxAsOf.toISOString(),
      heldValuePhp: heldValuePhp?.toString() ?? null,
      fxGapPhp: heldValuePhp ? heldValuePhp.minus(r.amountPhp).toString() : null,
      status: r.status,
      remittedAt: r.remittedAt?.toISOString() ?? null,
    };
  });
}

/**
 * Close the open settlement generation for one period and agency.
 *
 * Only an ACCRUED row can be remitted, and the guard is in the `where` rather
 * than a read-then-write, so two concurrent remittances cannot both claim the
 * same liability. A later accrual for the same period opens the next
 * generation rather than reopening this one.
 */
export async function markRemitted(
  tenantId: string,
  period: string,
  kind: StatutoryKind,
): Promise<boolean> {
  const { count } = await prisma.statutoryLiability.updateMany({
    where: { tenantId, period, kind, status: "ACCRUED" },
    data: { status: "REMITTED", remittedAt: new Date() },
  });
  return count === 1;
}
