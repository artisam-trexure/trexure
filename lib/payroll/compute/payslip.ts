import { Prisma } from "@/lib/generated/prisma/client";

import type { ResolvedRuleSet } from "../statutory/rules";
import {
  readBracketTable,
  readPercentageBounded,
  readProgressive,
  type BracketTableRules,
  type Centavos,
  type PercentageBoundedRules,
  type ProgressiveRules,
} from "../statutory/shapes";

/**
 * The payslip calculation pipeline (#230).
 *
 * **Pure.** No DB, no clock, no I/O — everything it needs arrives as arguments,
 * including the rule sets already resolved for the period. That is what makes
 * the one property this module exists to protect testable in isolation:
 *
 * ```
 * gross
 *   → less mandatory employee contributions (SSS, PhilHealth, Pag-IBIG)
 *   → less non-taxable (13th month up to ₱90,000 aggregate, de minimis)
 *   → = taxable income
 *   → withholding tax on THAT base
 *   → less post-tax deductions (salary advances)
 *   → = net pay
 * ```
 *
 * The order is load-bearing. Contributions come out **before** the tax base is
 * computed; compute tax first and every employee in the country is overtaxed,
 * quietly and plausibly. `assert`-style tests pin the ordering directly.
 *
 * **Employer share never touches net pay.** It is computed alongside and
 * returned separately: it is a company liability (#231's ledger), not a
 * deduction. Subtracting it is the other easy way to get this wrong.
 *
 * **The withholding tax this returns is PROVISIONAL, not the annual position.**
 * Annualise-and-divide reproduces the monthly table exactly for level pay — the
 * TRAIN monthly schedule *is* the annual one over 12 — but the arithmetic
 * asserts "this period repeats `periodsPerYear` times", which a 13th month or
 * any lump-sum bonus makes false. Such a period annualises as though the lump
 * sum were received every period, pushing it into a higher bracket, and the sum
 * of the periods over-withholds against what the year actually owes. That is
 * why BIR requires a year-end annualisation adjustment, and it is deliberately
 * NOT computed here: it needs the whole year, and this function sees one period.
 * Whoever runs December owns the true-up (tracked separately from #231/#232).
 *
 * **Net pay can go negative** when post-tax deductions exceed what is left.
 * That is deliberate: clamping at zero would silently under-collect and lose the
 * remainder, which is a worse failure than a negative number a caller can see.
 * A negative `netPhp` is a real answer meaning "this employee owes more than
 * this period pays" — #232 decides whether to reject the line or carry the
 * balance; this function will not decide it by rounding.
 *
 * **Money.** Callers speak `Prisma.Decimal` PHP, which is what the schema
 * stores and what the rest of the app passes around. Internally everything
 * converts to integer centavos, because that is the domain the statutory
 * readers (#229) are defined over and the only one where bracket boundaries and
 * half-centavo rates behave. Both directions are exact: a Decimal is scaled by
 * 100 and rounded half-up once, on the way in.
 */

const D = Prisma.Decimal;
type Decimal = Prisma.Decimal;

/** PHP → centavos, rounded half-up exactly once, at the boundary. */
export function toCentavos(php: Decimal | string | number): Centavos {
  return new D(php).mul(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toNumber();
}

/** Centavos → PHP. Exact: a centavo is always two decimal places. */
export function toPhp(centavos: Centavos): Decimal {
  return new D(centavos).div(100);
}

export type EarningKind = "BASE_SALARY" | "BONUS" | "ALLOWANCE" | "THIRTEENTH_MONTH";

/**
 * One compensation line, already resolved to an amount for THIS period.
 *
 * `deMinimis` marks an allowance within the BIR de-minimis limits. This module
 * does not police those limits — whoever configures the package owns that, and
 * the ceilings move independently of the schedules in #229. What it does
 * guarantee is the treatment: non-taxable, but still part of gross.
 *
 * The flag is only meaningful on an ALLOWANCE, and the union says so: a
 * 13th-month line carrying `deMinimis` would be counted as non-taxable twice —
 * once by each filter — and could exempt more than gross. Making it
 * unrepresentable is cheaper than remembering not to write it.
 */
export type EarningLine =
  | { label: string; kind: "ALLOWANCE"; amountPhp: Decimal; deMinimis?: boolean }
  | { label: string; kind: Exclude<EarningKind, "ALLOWANCE">; amountPhp: Decimal; deMinimis?: never };

/** A deduction applied AFTER tax — a salary advance repayment, typically. */
export type PostTaxDeductionLine = {
  label: string;
  amountPhp: Decimal;
  /** e.g. a `SalaryAdvance.id`, so a payslip line can be traced back. */
  sourceId?: string;
};

export type PayslipContext = {
  /**
   * 13th-month and other qualifying benefits already paid this calendar year.
   * The ₱90,000 exemption is an ANNUAL aggregate, so a period that ignores what
   * came before it exempts the same ₱90,000 twice.
   */
  thirteenthMonthYtdPhp?: Decimal;
  /**
   * Periods per year, for annualising the tax base. 12 = monthly, 24 =
   * semi-monthly, 26 = fortnightly. Must be a positive integer — see
   * `computePayslip`, which refuses anything else rather than producing NaN.
   */
  periodsPerYear?: number;
};

export type StatutoryLine = {
  kind: "SSS" | "PHILHEALTH" | "PAGIBIG";
  amountPhp: Decimal;
  /** The compensation the rate or bracket was applied to. */
  basisPhp: Decimal;
  ruleSetVersion: string;
};

export type EmployerStatutoryLine = StatutoryLine & {
  /** SSS Employees' Compensation — employer-only, on top of the employer share. */
  employerEcPhp: Decimal;
};

export type PayslipComputation = {
  earnings: EarningLine[];
  grossPhp: Decimal;
  statutoryEmployee: StatutoryLine[];
  statutoryEmployer: EmployerStatutoryLine[];
  /** Non-taxable portion of gross: exempt 13th month + de minimis allowances. */
  nonTaxablePhp: Decimal;
  taxableIncomePhp: Decimal;
  withholdingTaxPhp: Decimal;
  withholdingTaxRuleSetVersion: string | null;
  postTaxDeductions: PostTaxDeductionLine[];
  /** Everything withheld from the employee: statutory + tax + post-tax. */
  deductionsPhp: Decimal;
  netPhp: Decimal;
  /** Company cost on top of gross — a liability, never a deduction. */
  employerCostPhp: Decimal;
};

/** The annual ceiling on tax-exempt 13th-month pay and other benefits. */
export const THIRTEENTH_MONTH_EXEMPTION_PHP = new D(90_000);

const KINDS = ["SSS", "PHILHEALTH", "PAGIBIG"] as const;

/**
 * Which compensation each contribution is computed on.
 *
 * SSS is assessed on total compensation (its rule set says so in `basis`);
 * PhilHealth and Pag-IBIG are assessed on monthly BASIC salary. That is a fact
 * about the schemes, not about the tables, so it lives here rather than in the
 * rule set — #229 deliberately owns only "what does this table say for amount
 * X", and this module owns "which X".
 *
 * A period with NO `BASE_SALARY` line has a basic of zero, and that is answered
 * literally rather than guessed at: PhilHealth charges its ₱10,000 income floor,
 * Pag-IBIG charges zero, and SSS still assesses whatever total compensation the
 * period carries. So a standalone 13th-month or bonus run assessed through this
 * function WILL charge contributions. Whether such a run should be assessed at
 * all is the run engine's question (#232) — this function does not silently
 * decide it by treating an absent basic as "skip".
 */
const BASIS_OF: Record<(typeof KINDS)[number], "TOTAL" | "BASIC"> = {
  SSS: "TOTAL",
  PHILHEALTH: "BASIC",
  PAGIBIG: "BASIC",
};

const sum = (values: Decimal[]): Decimal => values.reduce((a, b) => a.plus(b), new D(0));

/**
 * Thrown when a rule set's `shape` is not one this kind can be read with.
 *
 * Nothing in the schema constrains `kind` to `shape` — an SSS row declared
 * PROGRESSIVE is a valid database row — so the dispatch below cannot assume a
 * two-way split just because only two shapes are contributions today. Naming the
 * offending row matches what #229's `hydrate` already does for a malformed one:
 * misconfigured reference data should say which row, not surface as a TypeError
 * from inside a reader.
 */
export class RuleShapeError extends Error {
  constructor(kind: string, shape: string, version: string, expected: string) {
    super(`Rule set ${version} (${kind}) is declared ${shape}, which cannot be read as ${expected}.`);
    this.name = "RuleShapeError";
  }
}

/** Read one contribution schedule, whichever of the two shapes it is. */
function readContribution(
  set: Pick<ResolvedRuleSet, "kind" | "shape" | "rules" | "version">,
  compensation: Centavos,
) {
  switch (set.shape) {
    case "BRACKET_TABLE":
      return readBracketTable(set.rules as BracketTableRules, compensation);
    case "PERCENTAGE_BOUNDED":
      return readPercentageBounded(set.rules as PercentageBoundedRules, compensation);
    case "PROGRESSIVE":
      // A valid shape, but not a contribution schedule — a tax table declared
      // as one is misconfigured reference data, not a contribution of ₱0.
      throw new RuleShapeError(set.kind, set.shape, set.version, "a contribution schedule");
    default: {
      // Genuinely exhaustive: a fourth shape added to #229 makes `set.shape`
      // no longer assignable to `never`, so it fails to COMPILE here rather
      // than reaching a payroll run. The throw is for a row whose shape is not
      // one the schema knows at all.
      const unreachable: never = set.shape;
      throw new RuleShapeError(set.kind, String(unreachable), set.version, "a contribution schedule");
    }
  }
}

/**
 * Compute one payslip.
 *
 * `ruleSets` must already be the ones in force for `period` — resolving them is
 * `requireRuleSet`'s job (#229), and doing it here would make this impure and
 * make a regenerated historical payslip depend on today's schedules.
 */
export function computePayslip(
  earnings: EarningLine[],
  ruleSets: ResolvedRuleSet[],
  period: { start: Date; end: Date },
  postTaxDeductions: PostTaxDeductionLine[] = [],
  context: PayslipContext = {},
): PayslipComputation {
  if (period.end < period.start) {
    throw new Error("Payslip period ends before it starts");
  }

  const periodsPerYear = context.periodsPerYear ?? 12;
  // Zero would make the annualised base 0 and the division 0/0 — a NaN payslip,
  // which serializes, persists and totals. A negative would annualise to a
  // negative base and come back as a legitimate-looking ₱0 of tax. Neither is
  // an answer; both are a caller error.
  if (!Number.isInteger(periodsPerYear) || periodsPerYear <= 0) {
    throw new Error(`periodsPerYear must be a positive integer, got ${periodsPerYear}`);
  }
  const byKind = new Map(ruleSets.map((r) => [r.kind, r] as const));

  const grossCentavos = earnings.reduce((t, e) => t + toCentavos(e.amountPhp), 0);
  const basicCentavos = earnings
    .filter((e) => e.kind === "BASE_SALARY")
    .reduce((t, e) => t + toCentavos(e.amountPhp), 0);

  // 1. Mandatory contributions, on the compensation each scheme assesses.
  const statutoryEmployee: StatutoryLine[] = [];
  const statutoryEmployer: EmployerStatutoryLine[] = [];

  for (const kind of KINDS) {
    const set = byKind.get(kind);
    if (!set) continue; // a jurisdiction without this scheme, or a period before it existed

    const compensation = BASIS_OF[kind] === "TOTAL" ? grossCentavos : basicCentavos;
    const c = readContribution(set, compensation);

    statutoryEmployee.push({
      kind,
      amountPhp: toPhp(c.employee),
      basisPhp: toPhp(c.basis),
      ruleSetVersion: set.version,
    });
    statutoryEmployer.push({
      kind,
      amountPhp: toPhp(c.employer),
      basisPhp: toPhp(c.basis),
      employerEcPhp: toPhp(c.employerEc),
      ruleSetVersion: set.version,
    });
  }

  const employeeStatutoryCentavos = statutoryEmployee.reduce((t, l) => t + toCentavos(l.amountPhp), 0);

  // 2. Non-taxable: de minimis in full, 13th month only up to what is left of
  //    the ₱90,000 annual aggregate. Neither is stripped from gross — they are
  //    pay, they simply are not taxed.
  const deMinimisCentavos = earnings
    .filter((e) => e.deMinimis === true)
    .reduce((t, e) => t + toCentavos(e.amountPhp), 0);

  const thirteenthCentavos = earnings
    .filter((e) => e.kind === "THIRTEENTH_MONTH")
    .reduce((t, e) => t + toCentavos(e.amountPhp), 0);

  const exemptionCapCentavos = toCentavos(THIRTEENTH_MONTH_EXEMPTION_PHP);
  const alreadyUsedCentavos = toCentavos(context.thirteenthMonthYtdPhp ?? new D(0));
  const remainingExemption = Math.max(0, exemptionCapCentavos - alreadyUsedCentavos);
  const exemptThirteenthCentavos = Math.min(thirteenthCentavos, remainingExemption);

  const nonTaxableCentavos = deMinimisCentavos + exemptThirteenthCentavos;

  // 3. The tax base — AFTER contributions and after the non-taxable portion.
  const taxableCentavos = Math.max(0, grossCentavos - employeeStatutoryCentavos - nonTaxableCentavos);

  // 4. Withholding tax. The brackets are annual, so the base is annualised,
  //    taxed, and divided back down — taxing a month against annual brackets
  //    directly would put almost everyone in the zero bracket.
  const taxSet = byKind.get("WITHHOLDING_TAX");
  let withholdingCentavos = 0;
  if (taxSet) {
    if (taxSet.shape !== "PROGRESSIVE") {
      throw new RuleShapeError(taxSet.kind, taxSet.shape, taxSet.version, "PROGRESSIVE");
    }
    const rules = taxSet.rules as ProgressiveRules;
    const annualTax = readProgressive(rules, taxableCentavos * periodsPerYear);
    withholdingCentavos = Math.round(annualTax / periodsPerYear);
  }

  // 5. Post-tax deductions, then net.
  const postTaxCentavos = postTaxDeductions.reduce((t, d) => t + toCentavos(d.amountPhp), 0);
  const deductionsCentavos = employeeStatutoryCentavos + withholdingCentavos + postTaxCentavos;

  const employerCostCentavos = statutoryEmployer.reduce(
    (t, l) => t + toCentavos(l.amountPhp) + toCentavos(l.employerEcPhp),
    0,
  );

  return {
    earnings,
    grossPhp: toPhp(grossCentavos),
    statutoryEmployee,
    statutoryEmployer,
    nonTaxablePhp: toPhp(nonTaxableCentavos),
    taxableIncomePhp: toPhp(taxableCentavos),
    withholdingTaxPhp: toPhp(withholdingCentavos),
    withholdingTaxRuleSetVersion: taxSet?.version ?? null,
    postTaxDeductions,
    deductionsPhp: toPhp(deductionsCentavos),
    netPhp: toPhp(grossCentavos - deductionsCentavos),
    employerCostPhp: toPhp(employerCostCentavos),
  };
}

/** Total of a set of lines, for callers assembling a run. */
export function totalPhp(lines: { amountPhp: Decimal }[]): Decimal {
  return sum(lines.map((l) => l.amountPhp));
}
