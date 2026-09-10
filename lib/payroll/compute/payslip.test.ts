import { describe, it, expect } from "vitest";
import { Prisma } from "@/lib/generated/prisma/client";

import { PH_RULE_SETS } from "../statutory/ph-rule-sets";
import type { ResolvedRuleSet } from "../statutory/rules";
import { readProgressive, type ProgressiveRules } from "../statutory/shapes";
import {
  computePayslip,
  toCentavos,
  toPhp,
  RuleShapeError,
  THIRTEENTH_MONTH_EXEMPTION_PHP,
  type EarningLine,
  type PayslipComputation,
  type PayslipContext,
  type PostTaxDeductionLine,
} from "./payslip";

/**
 * The payslip pipeline (#230). Pure in, pure out — every case here is a plain
 * function call, which is the point of the module.
 *
 * The rule sets are the real seeded PH schedules from #229, so these numbers
 * are pinned to the same circulars the golden vectors are.
 */

const D = Prisma.Decimal;
const php = (v: string | number) => new D(v);

/** The seeded PH schedules, as `resolveRuleSet` would hand them over. */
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

const PERIOD = { start: new Date("2026-01-01T00:00:00.000Z"), end: new Date("2026-01-31T00:00:00.000Z") };

const salary = (amount: string): EarningLine[] => [
  { label: "Monthly basic", kind: "BASE_SALARY", amountPhp: php(amount) },
];

/** The seeded PH schedules and a January 2026 period, which most cases share. */
const run = (
  earnings: EarningLine[],
  postTax: PostTaxDeductionLine[] = [],
  context: PayslipContext = {},
): PayslipComputation => computePayslip(earnings, PH, PERIOD, postTax, context);

const lineFor = (p: PayslipComputation, kind: "SSS" | "PHILHEALTH" | "PAGIBIG") =>
  p.statutoryEmployee.find((l) => l.kind === kind)!;

describe("computePayslip — the pipeline order", () => {
  it("deducts contributions BEFORE computing the tax base", () => {
    const p = run(salary("50000"));

    const contributions = p.statutoryEmployee.reduce((t, l) => t.plus(l.amountPhp), php(0));
    expect(contributions.gt(0)).toBe(true);

    // The property, stated directly: taxable income is gross less contributions
    // (nothing here is non-taxable). Reorder the pipeline and this fails.
    expect(p.taxableIncomePhp.toString()).toBe(p.grossPhp.minus(contributions).toString());
  });

  it("would tax more if contributions were ignored — the failure this guards", () => {
    const p = run(salary("50000"));

    const rules = PH.find((r) => r.kind === "WITHHOLDING_TAX")!.rules as ProgressiveRules;
    const taxIfOrderedWrong = readProgressive(rules, toCentavos(p.grossPhp) * 12) / 12;
    const taxAsComputed = toCentavos(p.withholdingTaxPhp);

    expect(taxAsComputed).toBeLessThan(taxIfOrderedWrong);
  });

  it("is pure — same inputs, same outputs, no mutation of the arguments", () => {
    const earnings = salary("50000");
    const snapshot = JSON.stringify(earnings.map((e) => e.amountPhp.toString()));

    const a = run(earnings);
    const b = run(earnings);

    expect(a.netPhp.toString()).toBe(b.netPhp.toString());
    expect(a.withholdingTaxPhp.toString()).toBe(b.withholdingTaxPhp.toString());
    expect(JSON.stringify(earnings.map((e) => e.amountPhp.toString()))).toBe(snapshot);
  });
});

describe("computePayslip — statutory contributions", () => {
  it("matches the seeded PH schedules for a ₱34,750 earner", () => {
    // The golden-vector case from #229: MSC ₱35,000 → EE ₱1,750 / ER ₱3,500 / EC ₱30.
    const p = run(salary("34750"));

    expect(lineFor(p, "SSS").amountPhp.toString()).toBe("1750");
    expect(lineFor(p, "SSS").basisPhp.toString()).toBe("35000");

    const sssEmployer = p.statutoryEmployer.find((l) => l.kind === "SSS")!;
    expect(sssEmployer.amountPhp.toString()).toBe("3500");
    expect(sssEmployer.employerEcPhp.toString()).toBe("30");
  });

  it("caps PhilHealth at the ₱100,000 ceiling and Pag-IBIG at the Maximum Fund Salary", () => {
    const p = run(salary("250000"));

    expect(lineFor(p, "PHILHEALTH").amountPhp.toString()).toBe("2500");
    expect(lineFor(p, "PHILHEALTH").basisPhp.toString()).toBe("100000");
    expect(lineFor(p, "PAGIBIG").amountPhp.toString()).toBe("200");
    expect(lineFor(p, "PAGIBIG").basisPhp.toString()).toBe("10000");
  });

  it("assesses SSS on total compensation but PhilHealth and Pag-IBIG on basic", () => {
    const withAllowance = [
      ...salary("20000"),
      { label: "Transport", kind: "ALLOWANCE" as const, amountPhp: php("15000") },
    ];
    const p = run(withAllowance);

    // SSS sees ₱35,000 total → the top MSC. PhilHealth sees ₱20,000 basic.
    expect(lineFor(p, "SSS").basisPhp.toString()).toBe("35000");
    expect(lineFor(p, "PHILHEALTH").basisPhp.toString()).toBe("20000");
    expect(lineFor(p, "PHILHEALTH").amountPhp.toString()).toBe("500");
  });

  it("carries the rule-set version on every line it produced", () => {
    const p = run(salary("30000"));
    for (const line of [...p.statutoryEmployee, ...p.statutoryEmployer]) {
      expect(line.ruleSetVersion).toMatch(/^PH-[A-Z_]+-\d{4}-\d{2}$/);
    }
    expect(p.withholdingTaxRuleSetVersion).toBe("PH-WITHHOLDING_TAX-2023-01");
  });
});

describe("computePayslip — employer share", () => {
  it("never reduces net pay", () => {
    const p = run(salary("50000"));

    const employerTotal = p.statutoryEmployer.reduce(
      (t, l) => t.plus(l.amountPhp).plus(l.employerEcPhp),
      php(0),
    );
    expect(employerTotal.gt(0)).toBe(true);
    expect(p.employerCostPhp.toString()).toBe(employerTotal.toString());

    // Net is gross less the EMPLOYEE side only.
    expect(p.netPhp.toString()).toBe(p.grossPhp.minus(p.deductionsPhp).toString());
    expect(p.deductionsPhp.lt(p.deductionsPhp.plus(employerTotal))).toBe(true);
  });

  it("returns the employer share separately from the employee share", () => {
    const p = run(salary("34750"));
    expect(lineFor(p, "SSS").amountPhp.toString()).toBe("1750");
    expect(p.statutoryEmployer.find((l) => l.kind === "SSS")!.amountPhp.toString()).toBe("3500");
  });
});

describe("computePayslip — non-taxable pay", () => {
  it("exempts 13th-month pay up to ₱90,000 without removing it from gross", () => {
    const earnings: EarningLine[] = [
      ...salary("30000"),
      { label: "13th month", kind: "THIRTEENTH_MONTH", amountPhp: php("30000") },
    ];
    const p = run(earnings);

    expect(p.grossPhp.toString()).toBe("60000"); // still pay
    expect(p.nonTaxablePhp.toString()).toBe("30000"); // just not taxed
  });

  it("taxes 13th-month pay above the ₱90,000 aggregate", () => {
    const earnings: EarningLine[] = [
      ...salary("30000"),
      { label: "13th month", kind: "THIRTEENTH_MONTH", amountPhp: php("120000") },
    ];
    const p = run(earnings);

    expect(p.nonTaxablePhp.toString()).toBe(THIRTEENTH_MONTH_EXEMPTION_PHP.toString());
  });

  it("counts the exemption against what the year has already used", () => {
    const earnings: EarningLine[] = [
      ...salary("30000"),
      { label: "13th month", kind: "THIRTEENTH_MONTH", amountPhp: php("50000") },
    ];
    // ₱70,000 already exempted this year leaves ₱20,000 of headroom.
    const p = run(earnings, [], { thirteenthMonthYtdPhp: php("70000") });

    expect(p.nonTaxablePhp.toString()).toBe("20000");
  });

  it("treats a de-minimis allowance as non-taxable but still as pay", () => {
    const earnings: EarningLine[] = [
      ...salary("30000"),
      { label: "Rice subsidy", kind: "ALLOWANCE", amountPhp: php("2000"), deMinimis: true },
      { label: "Transport", kind: "ALLOWANCE", amountPhp: php("3000") },
    ];
    const p = run(earnings);

    expect(p.grossPhp.toString()).toBe("35000");
    expect(p.nonTaxablePhp.toString()).toBe("2000");
  });
});

describe("computePayslip — tax and net", () => {
  it("annualises the tax base rather than reading a month against annual brackets", () => {
    // ₱30,000/month is ₱360,000/year — the 15% bracket. Read directly against
    // the annual table, a single month would fall in the 0% bracket.
    const p = run(salary("30000"));
    expect(p.withholdingTaxPhp.gt(0)).toBe(true);
  });

  it("applies salary advances AFTER tax", () => {
    const withoutAdvance = run(salary("50000"));
    const withAdvance = run(salary("50000"), [
      { label: "Salary advance repayment", amountPhp: php("5000"), sourceId: "adv_1" },
    ]);

    // The advance changes net, and does not change the tax.
    expect(withAdvance.withholdingTaxPhp.toString()).toBe(withoutAdvance.withholdingTaxPhp.toString());
    expect(withAdvance.netPhp.toString()).toBe(withoutAdvance.netPhp.minus(php("5000")).toString());
  });

  it("balances: gross − deductions = net, to the centavo", () => {
    for (const amount of ["12345.67", "34750", "50000", "83333.33", "250000"]) {
      const p = run(salary(amount), [{ label: "Advance", amountPhp: php("1234.56") }]);
      expect(p.netPhp.toString()).toBe(p.grossPhp.minus(p.deductionsPhp).toString());

      const parts = p.statutoryEmployee
        .reduce((t, l) => t.plus(l.amountPhp), php(0))
        .plus(p.withholdingTaxPhp)
        .plus(php("1234.56"));
      expect(p.deductionsPhp.toString()).toBe(parts.toString());
    }
  });

  it("produces amounts to the centavo, never a fraction of one", () => {
    const p = run(salary("33333.33"));
    for (const v of [p.grossPhp, p.taxableIncomePhp, p.withholdingTaxPhp, p.netPhp, p.employerCostPhp]) {
      expect(v.decimalPlaces()).toBeLessThanOrEqual(2);
    }
  });

  it("does not go negative when contributions exceed a tiny gross", () => {
    const p = run(salary("100"));
    expect(p.taxableIncomePhp.gte(0)).toBe(true);
    expect(p.withholdingTaxPhp.toString()).toBe("0");
  });
});

describe("computePayslip — the annualisation is provisional, not the annual position", () => {
  it("over-withholds on a lump-sum period, which a year-end true-up reconciles", () => {
    // ₱50,000/month with a ₱200,000 13th month in December. Annualise-and-divide
    // asserts "this period repeats 12 times", which December makes false: the
    // ₱110,000 taxable excess is annualised as if it were paid every month and
    // lands in the 30% bracket. The per-period arithmetic is right; the sum of
    // the periods is not the annual truth. Pinned so the gap is a known,
    // measured quantity rather than a surprise — the year-end adjustment that
    // closes it is deliberately not this function's job.
    const normal = run(salary("50000"));
    const december = run(
      [...salary("50000"), { label: "13th month", kind: "THIRTEENTH_MONTH", amountPhp: php("200000") }],
    );

    const withheldOverYear = normal.withholdingTaxPhp.mul(11).plus(december.withholdingTaxPhp);

    // What the year actually owes, computed once over the whole year.
    const rules = PH.find((r) => r.kind === "WITHHOLDING_TAX")!.rules as ProgressiveRules;
    const annualTaxable = normal.taxableIncomePhp.mul(11).plus(december.taxableIncomePhp);
    const owed = toPhp(readProgressive(rules, toCentavos(annualTaxable)));

    expect(withheldOverYear.gt(owed)).toBe(true);
    // Over-withheld by ~₱4,500 on this shape — an amount the employee gets back,
    // not one the pipeline may quietly keep.
    expect(withheldOverYear.minus(owed).toNumber()).toBeCloseTo(4506.63, 1);
  });

  it("lands on the annual figure for level pay, to within the per-period rounding", () => {
    // The TRAIN monthly table IS the annual one over 12, so for level pay the
    // sum of the periods is the annual answer — give or take the half-centavo
    // each period is rounded by, which is bounded at one centavo per period.
    const monthly = run(salary("50000"));
    const rules = PH.find((r) => r.kind === "WITHHOLDING_TAX")!.rules as ProgressiveRules;
    const annual = readProgressive(rules, toCentavos(monthly.taxableIncomePhp) * 12);

    expect(Math.abs(toCentavos(monthly.withholdingTaxPhp) * 12 - annual)).toBeLessThanOrEqual(12);
  });
});

describe("computePayslip — refuses inputs it cannot answer", () => {
  it("rejects periodsPerYear of 0 rather than returning a NaN payslip", () => {
    // 0 makes the annualised base 0 and the division 0/0. A NaN payslip
    // serializes, persists and totals — worse than a thrown one.
    expect(() => run(salary("50000"), [], { periodsPerYear: 0 })).toThrow(/positive integer/);
  });

  it("rejects a negative or fractional periodsPerYear", () => {
    // A negative annualises to a negative base, which reads back as a
    // legitimate-looking ₱0 of tax.
    expect(() => run(salary("50000"), [], { periodsPerYear: -12 })).toThrow(/positive integer/);
    expect(() => run(salary("50000"), [], { periodsPerYear: 12.5 })).toThrow(/positive integer/);
  });

  it("names the row when a rule set's shape cannot be read for its kind", () => {
    // Nothing in the schema ties `kind` to `shape`, so an SSS row declared
    // PROGRESSIVE is a valid database row. It should say which row, not surface
    // as a TypeError from inside a reader.
    const misdeclared = PH.map((r) =>
      r.kind === "SSS" ? { ...r, shape: "PROGRESSIVE" as const } : r,
    );

    expect(() => computePayslip(salary("50000"), misdeclared, PERIOD)).toThrow(RuleShapeError);
    expect(() => computePayslip(salary("50000"), misdeclared, PERIOD)).toThrow(/PH-SSS-2025-01/);
  });

  it("names the row when the tax rule set is not PROGRESSIVE", () => {
    const misdeclared = PH.map((r) =>
      r.kind === "WITHHOLDING_TAX" ? { ...r, shape: "BRACKET_TABLE" as const } : r,
    );
    expect(() => computePayslip(salary("50000"), misdeclared, PERIOD)).toThrow(/PH-WITHHOLDING_TAX-2023-01/);
  });
});

describe("computePayslip — a negative net is a real answer", () => {
  it("does not clamp when post-tax deductions exceed what is left", () => {
    // Clamping would silently under-collect and lose the remainder. #232 decides
    // whether to reject the line or carry the balance; this function will not
    // decide it by rounding.
    const p = run(salary("20000"), [{ label: "Advance repayment", amountPhp: php("50000") }]);

    expect(p.netPhp.lt(0)).toBe(true);
    expect(p.netPhp.toString()).toBe(p.grossPhp.minus(p.deductionsPhp).toString());
  });
});

describe("computePayslip — missing rule sets and bad periods", () => {
  it("computes what it can when a jurisdiction has no tax table", () => {
    const noTax = PH.filter((r) => r.kind !== "WITHHOLDING_TAX");
    const p = computePayslip(salary("50000"), noTax, PERIOD);

    expect(p.withholdingTaxPhp.toString()).toBe("0");
    expect(p.withholdingTaxRuleSetVersion).toBeNull();
    expect(p.statutoryEmployee).toHaveLength(3);
  });

  it("rejects a period that ends before it starts", () => {
    expect(() =>
      computePayslip(salary("50000"), PH, { start: PERIOD.end, end: PERIOD.start }),
    ).toThrow(/ends before it starts/);
  });
});
