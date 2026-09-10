import type {
  BracketTableRules,
  PercentageBoundedRules,
  ProgressiveRules,
  StatutoryRules,
} from "./shapes";

/**
 * Philippine statutory schedules as versioned, effective-dated data (#229).
 *
 * ⚠️ **These figures are transcribed from the primary sources cited on each rule
 * set and have NOT yet been signed off by anyone with PH payroll-compliance
 * responsibility.** They must be before real salaries run through them. Every
 * number here is traceable to the `source` string on its rule set — if you
 * change one, change the citation with it.
 *
 * Adding next year's schedule is a data change, never a code change: insert a
 * new row with a later `effectiveFrom` and close the old one by setting its
 * `effectiveTo`. `resolveRuleSet` then serves the right schedule for any date,
 * including a historical payslip's.
 */

const peso = (amount: number): number => Math.round(amount * 100);

/** "2.5" → 250 basis points. Rates live as integers so the arithmetic can too. */
const percent = (rate: number): number => Math.round(rate * 100);

export type SeedRuleSet = {
  jurisdiction: "PH";
  kind: "SSS" | "PHILHEALTH" | "PAGIBIG" | "WITHHOLDING_TAX";
  shape: "BRACKET_TABLE" | "PERCENTAGE_BOUNDED" | "PROGRESSIVE";
  version: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  source: string;
  rules: StatutoryRules;
};

/**
 * SSS — 15% of the Monthly Salary Credit (employee 5%, employer 10%), MSC from
 * ₱5,000 to ₱35,000 in ₱500 steps, plus the employer-only Employees'
 * Compensation premium (₱10 below MSC ₱15,000, ₱30 at or above it).
 *
 * Generated rather than transcribed row by row: 61 hand-typed rows is 61 chances
 * to fat-finger a peso, and the schedule is fully determined by the rate, the
 * step and the EC threshold. The golden vectors pin the result against the
 * published table.
 *
 * A compensation range maps to the MSC it brackets: MSC m covers
 * [m − ₱250, m + ₱249.99]. The bottom row is open downward (there is a minimum
 * MSC — SSS does not exempt low earners) and the top row open upward.
 */
function buildSssBrackets(): BracketTableRules {
  const MSC_MIN = 5_000;
  const MSC_MAX = 35_000;
  const STEP = 500;
  const EMPLOYEE_RATE = 0.05;
  const EMPLOYER_RATE = 0.1;
  const EC_THRESHOLD_MSC = 15_000;

  const brackets: BracketTableRules["brackets"] = [];
  for (let msc = MSC_MIN; msc <= MSC_MAX; msc += STEP) {
    const isFirst = msc === MSC_MIN;
    const isLast = msc === MSC_MAX;
    brackets.push({
      compensationFrom: isFirst ? 0 : peso(msc - STEP / 2),
      compensationTo: isLast ? null : peso(msc + STEP / 2) - 1, // …249.99
      msc: peso(msc),
      employee: peso(msc * EMPLOYEE_RATE),
      employer: peso(msc * EMPLOYER_RATE),
      employerEc: peso(msc >= EC_THRESHOLD_MSC ? 30 : 10),
    });
  }
  return { basis: "TOTAL_COMPENSATION", brackets };
}

/**
 * PhilHealth — 5% of monthly basic salary, split evenly between employee and
 * employer, with a ₱10,000 income floor (minimum ₱500 total, ₱250 each) and a
 * ₱100,000 ceiling (maximum ₱5,000 total, ₱2,500 each).
 */
const philhealthRules: PercentageBoundedRules = {
  salaryFloor: peso(10_000),
  salaryCeiling: peso(100_000),
  employeeRateTiers: [{ upTo: null, rateBp: percent(2.5) }],
  employerRateBp: percent(2.5),
};

/**
 * Pag-IBIG — employee 1% at or below ₱1,500 of monthly compensation and 2%
 * above it; employer 2%. Both are computed on the Maximum Fund Salary of
 * ₱10,000, so both shares cap at ₱200. No floor.
 */
const pagibigRules: PercentageBoundedRules = {
  salaryFloor: null,
  salaryCeiling: peso(10_000), // Maximum Fund Salary
  employeeRateTiers: [
    { upTo: peso(1_500), rateBp: percent(1) },
    { upTo: null, rateBp: percent(2) },
  ],
  employerRateBp: percent(2),
};

/**
 * Withholding tax — the TRAIN second-phase annual schedule, in force from
 * 1 January 2023 and unchanged since.
 *
 * ⚠️ The ₱2M–₱8M bracket is **30%**, not 32%. 32% is the pre-2023 first-phase
 * rate and is still widely repeated by secondary sources; it is wrong here.
 */
const withholdingTaxRules: ProgressiveRules = {
  period: "ANNUAL",
  brackets: [
    { from: 0, to: peso(250_000), baseTax: 0, rateBp: percent(0) },
    { from: peso(250_000) + 1, to: peso(400_000), baseTax: 0, rateBp: percent(15) },
    { from: peso(400_000) + 1, to: peso(800_000), baseTax: peso(22_500), rateBp: percent(20) },
    { from: peso(800_000) + 1, to: peso(2_000_000), baseTax: peso(102_500), rateBp: percent(25) },
    { from: peso(2_000_000) + 1, to: peso(8_000_000), baseTax: peso(402_500), rateBp: percent(30) },
    { from: peso(8_000_000) + 1, to: null, baseTax: peso(2_202_500), rateBp: percent(35) },
  ],
};

export const PH_RULE_SETS: SeedRuleSet[] = [
  {
    jurisdiction: "PH",
    kind: "SSS",
    shape: "BRACKET_TABLE",
    version: "PH-SSS-2025-01",
    effectiveFrom: new Date("2025-01-01T00:00:00.000Z"),
    effectiveTo: null,
    source:
      "SSS Circular No. 2024-006 (19 Dec 2024) — Revised Schedule of Contributions effective 1 January 2025; 15% rate under RA 11199 (Social Security Act of 2018).",
    rules: buildSssBrackets(),
  },
  {
    jurisdiction: "PH",
    kind: "PHILHEALTH",
    shape: "PERCENTAGE_BOUNDED",
    version: "PH-PHILHEALTH-2024-01",
    effectiveFrom: new Date("2024-01-01T00:00:00.000Z"),
    effectiveTo: null,
    source:
      "PhilHealth Circular No. 2020-0005 — Premium Contribution Schedule in the National Health Insurance Program (Revision 1); 5% rate with a ₱10,000 income floor and ₱100,000 ceiling, retained for 2026 per PhilHealth Advisory No. 2025-0002.",
    rules: philhealthRules,
  },
  {
    jurisdiction: "PH",
    kind: "PAGIBIG",
    shape: "PERCENTAGE_BOUNDED",
    version: "PH-PAGIBIG-2024-02",
    effectiveFrom: new Date("2024-02-01T00:00:00.000Z"),
    effectiveTo: null,
    source:
      "HDMF Circular No. 460 (15 Jan 2024) — Guidelines on the Increase in the Maximum Fund Salary to ₱10,000, effective February 2024.",
    rules: pagibigRules,
  },
  {
    jurisdiction: "PH",
    kind: "WITHHOLDING_TAX",
    shape: "PROGRESSIVE",
    version: "PH-WITHHOLDING_TAX-2023-01",
    effectiveFrom: new Date("2023-01-01T00:00:00.000Z"),
    effectiveTo: null,
    source:
      "RA 10963 (TRAIN) as implemented by BIR Revenue Regulations No. 8-2018 — second-phase graduated income tax schedule effective 1 January 2023.",
    rules: withholdingTaxRules,
  },
];
