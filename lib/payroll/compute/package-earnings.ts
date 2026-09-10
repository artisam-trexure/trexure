import { Prisma } from "@/lib/generated/prisma/client";

import type { EarningKind, EarningLine } from "./payslip";

/**
 * `CompensationPackage` → the earning lines for one pay period (#230).
 *
 * Kept separate from `computePayslip` so the calculation stays a pure function
 * of amounts: this module owns the one judgement that depends on the package
 * model — how a cadence maps onto a period — and nothing else.
 *
 * Non-monetary benefits are deliberately NOT earnings. A `BENEFIT_NON_MONETARY`
 * item has a notional value, not cash; it becomes pay only once it is converted
 * (#135), and the conversion produces a monetary item of its own. Counting the
 * notional here would inflate gross, and with it every contribution computed on
 * it.
 */

const D = Prisma.Decimal;

/** What a package item looks like to this module — the DB row, or any subset. */
export type PackageItemInput = {
  type: "BASE_SALARY" | "BONUS" | "ALLOWANCE" | "BENEFIT_NON_MONETARY";
  label: string;
  amount: Prisma.Decimal | string | null;
  cadence: "MONTHLY" | "ANNUAL" | "ONE_OFF";
  /** Marks an allowance as within the BIR de-minimis limits. */
  deMinimis?: boolean;
};

const KIND_OF: Record<"BASE_SALARY" | "BONUS", Exclude<EarningKind, "ALLOWANCE" | "THIRTEENTH_MONTH">> = {
  BASE_SALARY: "BASE_SALARY",
  BONUS: "BONUS",
};

/**
 * The lines a package contributes to one period.
 *
 * - `MONTHLY` pays in full each period (`periodsPerYear` 12).
 * - `ANNUAL` is spread evenly across the year's periods — a 14th-month
 *   guarantee is earned monthly even though it is paid once, and spreading it
 *   is what keeps each period's contributions and tax base stable.
 * - `ONE_OFF` pays in full, once. Deciding WHICH period a one-off belongs to
 *   needs the run's dates and the item's own date, which is the run engine's
 *   job (#232); pass only the one-offs that belong to this period.
 *
 * Items with no `amount` are skipped rather than treated as zero — a monetary
 * item without an amount is bad data, and silently paying ₱0 hides it.
 */
export function earningsForPeriod(
  items: PackageItemInput[],
  opts: { periodsPerYear?: number } = {},
): EarningLine[] {
  const periodsPerYear = opts.periodsPerYear ?? 12;

  return items.flatMap((item): EarningLine[] => {
    if (item.type === "BENEFIT_NON_MONETARY") return [];
    if (item.amount === null) return [];

    const full = new D(item.amount);
    const amountPhp =
      item.cadence === "ANNUAL"
        ? full.div(periodsPerYear).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
        : full;

    // The two branches are written out rather than spread together because
    // `deMinimis` is only representable on an ALLOWANCE (see `EarningLine`).
    return item.type === "ALLOWANCE"
      ? [{ label: item.label, kind: "ALLOWANCE" as const, amountPhp, ...(item.deMinimis ? { deMinimis: true } : {}) }]
      : [{ label: item.label, kind: KIND_OF[item.type], amountPhp }];
  });
}
