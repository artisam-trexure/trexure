import { Prisma } from "@/lib/generated/prisma/client";
import type {
  EarningLine,
  PayslipComputation,
  PostTaxDeductionLine,
  StatutoryLine,
  EmployerStatutoryLine,
} from "../compute/payslip";

/**
 * Freezing a `PayslipComputation` onto a payroll line (#232).
 *
 * Every money value crosses as a decimal **string**. JSON has one number type
 * and it is a float, so `JSON.stringify` on a `Prisma.Decimal` that happens to
 * hold ₱33,333.33 is exactly the class of thing this stack has spent three
 * issues avoiding. Strings round-trip exactly.
 *
 * The codec is explicit rather than a generic deep-walk: a new field on
 * `PayslipComputation` should fail to compile here, not silently fail to be
 * frozen.
 */

const D = Prisma.Decimal;
type Json = Prisma.InputJsonValue;

type SerializedEarning = { label: string; kind: EarningLine["kind"]; amountPhp: string; deMinimis?: boolean };
type SerializedStatutory = { kind: StatutoryLine["kind"]; amountPhp: string; basisPhp: string; ruleSetVersion: string };
type SerializedEmployer = SerializedStatutory & { employerEcPhp: string };
type SerializedPostTax = { label: string; amountPhp: string; sourceId?: string };

export type SerializedComputation = {
  v: 1;
  earnings: SerializedEarning[];
  grossPhp: string;
  statutoryEmployee: SerializedStatutory[];
  statutoryEmployer: SerializedEmployer[];
  nonTaxablePhp: string;
  taxableIncomePhp: string;
  withholdingTaxPhp: string;
  withholdingTaxRuleSetVersion: string | null;
  postTaxDeductions: SerializedPostTax[];
  deductionsPhp: string;
  netPhp: string;
  employerCostPhp: string;
};

export function serializeComputation(c: PayslipComputation): SerializedComputation {
  return {
    v: 1,
    earnings: c.earnings.map((e) => ({
      label: e.label,
      kind: e.kind,
      amountPhp: e.amountPhp.toString(),
      ...(e.kind === "ALLOWANCE" && e.deMinimis ? { deMinimis: true } : {}),
    })) as SerializedEarning[],
    grossPhp: c.grossPhp.toString(),
    statutoryEmployee: c.statutoryEmployee.map((l) => ({
      kind: l.kind,
      amountPhp: l.amountPhp.toString(),
      basisPhp: l.basisPhp.toString(),
      ruleSetVersion: l.ruleSetVersion,
    })),
    statutoryEmployer: c.statutoryEmployer.map((l) => ({
      kind: l.kind,
      amountPhp: l.amountPhp.toString(),
      basisPhp: l.basisPhp.toString(),
      employerEcPhp: l.employerEcPhp.toString(),
      ruleSetVersion: l.ruleSetVersion,
    })),
    nonTaxablePhp: c.nonTaxablePhp.toString(),
    taxableIncomePhp: c.taxableIncomePhp.toString(),
    withholdingTaxPhp: c.withholdingTaxPhp.toString(),
    withholdingTaxRuleSetVersion: c.withholdingTaxRuleSetVersion,
    postTaxDeductions: c.postTaxDeductions.map((d) => ({
      label: d.label,
      amountPhp: d.amountPhp.toString(),
      ...(d.sourceId ? { sourceId: d.sourceId } : {}),
    })),
    deductionsPhp: c.deductionsPhp.toString(),
    netPhp: c.netPhp.toString(),
    employerCostPhp: c.employerCostPhp.toString(),
  };
}

/** For the Prisma `Json` column, which will not take a bare interface. */
export const asJson = (c: SerializedComputation): Json => c as unknown as Json;

/**
 * Revive a frozen computation. Returns null for anything that is not a v1
 * snapshot — a line written before this column existed, or a hand-edited row —
 * so the caller can decide, rather than reviving half a payslip.
 */
export function deserializeComputation(value: unknown): PayslipComputation | null {
  if (!value || typeof value !== "object") return null;
  const s = value as Partial<SerializedComputation>;
  if (s.v !== 1 || !Array.isArray(s.earnings) || typeof s.netPhp !== "string") return null;

  return {
    earnings: s.earnings.map((e) => ({
      label: e.label,
      kind: e.kind,
      amountPhp: new D(e.amountPhp),
      ...(e.kind === "ALLOWANCE" && e.deMinimis ? { deMinimis: true } : {}),
    })) as EarningLine[],
    grossPhp: new D(s.grossPhp!),
    statutoryEmployee: (s.statutoryEmployee ?? []).map(
      (l): StatutoryLine => ({
        kind: l.kind,
        amountPhp: new D(l.amountPhp),
        basisPhp: new D(l.basisPhp),
        ruleSetVersion: l.ruleSetVersion,
      }),
    ),
    statutoryEmployer: (s.statutoryEmployer ?? []).map(
      (l): EmployerStatutoryLine => ({
        kind: l.kind,
        amountPhp: new D(l.amountPhp),
        basisPhp: new D(l.basisPhp),
        employerEcPhp: new D(l.employerEcPhp),
        ruleSetVersion: l.ruleSetVersion,
      }),
    ),
    nonTaxablePhp: new D(s.nonTaxablePhp!),
    taxableIncomePhp: new D(s.taxableIncomePhp!),
    withholdingTaxPhp: new D(s.withholdingTaxPhp!),
    withholdingTaxRuleSetVersion: s.withholdingTaxRuleSetVersion ?? null,
    postTaxDeductions: (s.postTaxDeductions ?? []).map(
      (d): PostTaxDeductionLine => ({
        label: d.label,
        amountPhp: new D(d.amountPhp),
        ...(d.sourceId ? { sourceId: d.sourceId } : {}),
      }),
    ),
    deductionsPhp: new D(s.deductionsPhp!),
    netPhp: new D(s.netPhp),
    employerCostPhp: new D(s.employerCostPhp!),
  };
}
