/**
 * The three shapes a statutory schedule can take (#229), and the readers that
 * answer "what does this rule set say for this base amount?".
 *
 * Pure and DB-free — the payroll calculation pipeline (#230) layers on top and
 * owns everything these deliberately do not: which base each kind applies to,
 * the order deductions are taken in, de-minimis and 13th-month treatment,
 * annualisation, rounding policy across a whole payslip, and the SSS regular-SS
 * / WISP split that remittance reporting (R-3/R-5) needs above MSC ₱20,000.
 * Here, a rule set is only ever asked one question at a time.
 *
 * **Everything is an integer.** Money is centavos and rates are basis points, so
 * no arithmetic on this path touches a float: statutory schedules are defined to
 * the centavo, and both the ₱0.005 boundaries between two SSS brackets and the
 * half-centavo products of a percentage rate are exactly where binary floating
 * point stops being trustworthy.
 *
 * These types describe rows that may have been written by hand or by a future
 * admin tool, so nothing here should be reached without going through
 * `parseRules` (see `./schema.ts`) first — the readers assume a validated row.
 */

export type Centavos = number;
/** Basis points: 250 = 2.5%. */
export type BasisPoints = number;

const BP_DIVISOR = 10_000;

/**
 * SSS: a table over the Monthly Salary Credit. The compensation range picks the
 * row; the row carries the fixed peso amounts. This cannot be collapsed to
 * `rate × gross` — the MSC steps in ₱500 increments and both ends are clamped.
 */
export type BracketTableRules = {
  /** What the compensation range is matched against. */
  basis: "TOTAL_COMPENSATION";
  brackets: {
    /** Inclusive lower bound of the compensation range, in centavos. */
    compensationFrom: Centavos;
    /** Inclusive upper bound, or null for the open-ended top row. */
    compensationTo: Centavos | null;
    /** Monthly Salary Credit this row assigns. */
    msc: Centavos;
    employee: Centavos;
    employer: Centavos;
    /** Employees' Compensation — employer-only, on top of `employer`. */
    employerEc: Centavos;
  }[];
};

/**
 * PhilHealth and Pag-IBIG: a percentage of compensation, clamped by a floor and
 * a ceiling. `employeeRateTiers` covers Pag-IBIG, where the employee rate itself
 * depends on compensation (1% at or below ₱1,500, 2% above); PhilHealth is the
 * degenerate single-tier case.
 *
 * `salaryFloor` and `salaryCeiling` are nullable but never optional — an absent
 * key would silently skip the clamp, so `parseRules` requires them explicitly.
 */
export type PercentageBoundedRules = {
  /** Compensation below this is treated AS this (PhilHealth's income floor). */
  salaryFloor: Centavos | null;
  /** Compensation above this is treated AS this (Pag-IBIG's Maximum Fund Salary). */
  salaryCeiling: Centavos | null;
  /** First tier whose `upTo` is >= compensation wins; `upTo: null` is the last. */
  employeeRateTiers: { upTo: Centavos | null; rateBp: BasisPoints }[];
  employerRateBp: BasisPoints;
};

/**
 * Withholding tax: `baseTax` plus `rateBp` on the excess over `from`. Brackets
 * are annual; the pipeline (#230) owns annualisation of a pay period.
 */
export type ProgressiveRules = {
  period: "ANNUAL";
  brackets: {
    from: Centavos;
    to: Centavos | null;
    baseTax: Centavos;
    rateBp: BasisPoints;
  }[];
};

export type StatutoryRules = BracketTableRules | PercentageBoundedRules | ProgressiveRules;

/** What a rule set says for one compensation amount. */
export type Contribution = {
  employee: Centavos;
  employer: Centavos;
  /** Employer-only Employees' Compensation premium; 0 where the kind has none. */
  employerEc: Centavos;
  /** The intermediate the amounts were computed from (MSC, clamped salary, …). */
  basis: Centavos;
};

/**
 * Apply a basis-point rate to a centavo amount, rounding half-up to the centavo.
 * Both operands are integers, so the product is exact and the only rounding is
 * the deliberate one here.
 */
function applyBp(amount: Centavos, rateBp: BasisPoints): Centavos {
  return Math.round((amount * rateBp) / BP_DIVISOR);
}

/**
 * Thrown when a rule set cannot answer for the given input — a gap in a table,
 * or a compensation no row covers. Never returns a plausible-looking zero: wrong
 * money that nobody notices is worse than a payroll run that stops.
 */
export class RuleGapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RuleGapError";
  }
}

export function readBracketTable(rules: BracketTableRules, compensation: Centavos): Contribution {
  const row = rules.brackets.find(
    (b) => compensation >= b.compensationFrom && (b.compensationTo === null || compensation <= b.compensationTo),
  );
  if (!row) {
    // A validated table starts at 0 and is contiguous, so this is unreachable
    // for a parsed rule set — and if it ever is reached, the lowest bracket is
    // NOT a safe guess: "below the table" and "in a hole in the table" are
    // different bugs and only one of them has a right answer.
    throw new RuleGapError(`No bracket covers compensation ${compensation} centavos`);
  }
  return { employee: row.employee, employer: row.employer, employerEc: row.employerEc, basis: row.msc };
}

export function readPercentageBounded(rules: PercentageBoundedRules, compensation: Centavos): Contribution {
  let basis = compensation;
  if (rules.salaryFloor !== null && basis < rules.salaryFloor) basis = rules.salaryFloor;
  if (rules.salaryCeiling !== null && basis > rules.salaryCeiling) basis = rules.salaryCeiling;

  // The employee TIER is chosen on actual compensation, not the clamped basis —
  // Pag-IBIG's 1%/2% split is a fact about what the employee earns.
  const tier = rules.employeeRateTiers.find((t) => t.upTo === null || compensation <= t.upTo);
  if (!tier) {
    throw new RuleGapError(`No employee rate tier covers compensation ${compensation} centavos`);
  }

  return {
    employee: applyBp(basis, tier.rateBp),
    employer: applyBp(basis, rules.employerRateBp),
    employerEc: 0,
    basis,
  };
}

/** Tax due on `taxableIncome` for the period the brackets are defined over. */
export function readProgressive(rules: ProgressiveRules, taxableIncome: Centavos): Centavos {
  // Zero or negative taxable income is a real answer, not a gap.
  if (taxableIncome <= 0) return 0;

  const row = rules.brackets.find(
    (b) => taxableIncome >= b.from && (b.to === null || taxableIncome <= b.to),
  );
  if (!row) {
    throw new RuleGapError(`No tax bracket covers taxable income ${taxableIncome} centavos`);
  }
  return row.baseTax + applyBp(taxableIncome - row.from, row.rateBp);
}
