import { z } from "zod";

import type { BracketTableRules, PercentageBoundedRules, ProgressiveRules } from "./shapes";

/**
 * Parsing the `rules` JSONB at the boundary (#229).
 *
 * The premise of this module is that next year's schedule is a data change,
 * never a code change — a new row, written by a seed, by hand, or by a future
 * admin tool. That makes every read of `rules` a read of arbitrary input, and
 * the readers in `./shapes.ts` fail OPEN on a malformed row: a missing
 * `salaryCeiling` skips the clamp (`basis > undefined` is false) and
 * over-contributes by 50% without raising anything at all.
 *
 * So nothing gets to the arithmetic without coming through here first. A row
 * that does not match the structure its `shape` column claims is a 422, the same
 * loud failure as a row that is missing entirely — wrong money nobody notices is
 * worse than a payroll run that stops.
 *
 * Table contiguity is part of the shape, not a separate lint: a gap between two
 * brackets is exactly the case the readers cannot answer correctly, so it is
 * rejected at parse time rather than discovered mid-payslip.
 */

const centavos = z.int();
/** Basis points: 250 = 2.5%. Integer, so no rate ever reaches a float. */
const basisPoints = z.int().min(0).max(10_000);

/**
 * `.nullable()` and NOT `.nullish()`, deliberately: an absent key is the bug
 * this schema exists to catch. "No ceiling" must be written as `null`.
 */
const bound = centavos.nullable();

const bracketTable = z.strictObject({
  basis: z.literal("TOTAL_COMPENSATION"),
  brackets: z
    .array(
      z.strictObject({
        compensationFrom: centavos,
        compensationTo: centavos.nullable(),
        msc: centavos,
        employee: centavos,
        employer: centavos,
        employerEc: centavos,
      }),
    )
    .min(1)
    .superRefine((brackets, ctx) => {
      if (brackets[0]!.compensationFrom !== 0) {
        ctx.addIssue({
          code: "custom",
          message: "The first bracket must start at 0 — a table with a floor cannot answer for compensation below it.",
        });
      }
      if (brackets.at(-1)!.compensationTo !== null) {
        ctx.addIssue({ code: "custom", message: "The last bracket must be open upward (compensationTo: null)." });
      }
      for (let i = 1; i < brackets.length; i++) {
        const prev = brackets[i - 1]!;
        if (prev.compensationTo === null || brackets[i]!.compensationFrom !== prev.compensationTo + 1) {
          ctx.addIssue({
            code: "custom",
            message: `Bracket ${i} does not start where bracket ${i - 1} ends — a gap here is money nobody can compute.`,
          });
        }
      }
    }),
});

const percentageBounded = z
  .strictObject({
    salaryFloor: bound,
    salaryCeiling: bound,
    employeeRateTiers: z
      .array(z.strictObject({ upTo: centavos.nullable(), rateBp: basisPoints }))
      .min(1)
      .superRefine((tiers, ctx) => {
        // The reader is first-match, so the ceilings must strictly ascend: a
        // tier whose `upTo` does not rise above the one before it can never be
        // reached, and the tier that shadows it pays a different rate. Same
        // failure as a gap in a bracket table — the wrong row, confidently.
        if (tiers.at(-1)!.upTo !== null) {
          ctx.addIssue({
            code: "custom",
            message: "The last employee rate tier must be open upward (upTo: null), or high earners match no tier.",
          });
        }
        for (let i = 0; i < tiers.length - 1; i++) {
          const upTo = tiers[i]!.upTo;
          if (upTo === null) {
            ctx.addIssue({
              code: "custom",
              message: `Employee rate tier ${i} is open upward but is not the last — every tier after it is unreachable.`,
            });
            continue;
          }
          const prev = i > 0 ? tiers[i - 1]!.upTo : null;
          if (prev !== null && upTo <= prev) {
            ctx.addIssue({
              code: "custom",
              message: `Employee rate tier ${i} does not raise the ceiling above tier ${i - 1} — an out-of-order tier is unreachable and the one shadowing it pays the wrong rate.`,
            });
          }
        }
      }),
    employerRateBp: basisPoints,
  })
  // The reader clamps floor-then-ceiling unconditionally, so an inverted pair
  // collapses every earner onto the ceiling: one flat contribution for the whole
  // workforce, from a row that would otherwise parse clean.
  .refine((r) => r.salaryFloor === null || r.salaryCeiling === null || r.salaryFloor <= r.salaryCeiling, {
    message: "salaryFloor must not exceed salaryCeiling — an inverted pair clamps every compensation to the same basis.",
  });

const progressive = z.strictObject({
  period: z.literal("ANNUAL"),
  brackets: z
    .array(
      z.strictObject({
        from: centavos,
        to: centavos.nullable(),
        baseTax: centavos,
        rateBp: basisPoints,
      }),
    )
    .min(1)
    .superRefine((brackets, ctx) => {
      if (brackets[0]!.from !== 0) {
        ctx.addIssue({ code: "custom", message: "The first tax bracket must start at 0." });
      }
      if (brackets.at(-1)!.to !== null) {
        ctx.addIssue({ code: "custom", message: "The last tax bracket must be open upward (to: null)." });
      }
      for (let i = 1; i < brackets.length; i++) {
        const prev = brackets[i - 1]!;
        if (prev.to === null || brackets[i]!.from !== prev.to + 1) {
          ctx.addIssue({
            code: "custom",
            message: `Tax bracket ${i} does not start where bracket ${i - 1} ends — a gap here reads as no tax at all.`,
          });
        }
      }
    }),
});

export type RuleShape = "BRACKET_TABLE" | "PERCENTAGE_BOUNDED" | "PROGRESSIVE";

const BY_SHAPE = {
  BRACKET_TABLE: bracketTable,
  PERCENTAGE_BOUNDED: percentageBounded,
  PROGRESSIVE: progressive,
} as const;

/** The rules type a given `shape` column promises. */
export type RulesForShape<S extends RuleShape> = S extends "BRACKET_TABLE"
  ? BracketTableRules
  : S extends "PERCENTAGE_BOUNDED"
    ? PercentageBoundedRules
    : ProgressiveRules;

/**
 * Parse a row's `rules` against the structure its `shape` column claims.
 * Throws `ZodError` on a mismatch; callers turn that into the transport-level
 * failure they own (`resolveRuleSet` raises a 422).
 */
export function parseRules<S extends RuleShape>(shape: S, rules: unknown): RulesForShape<S> {
  return BY_SHAPE[shape].parse(rules) as RulesForShape<S>;
}

/**
 * Non-throwing form, for a seed or an admin UI that wants to report every issue.
 * Generic in the same way `parseRules` is, so `.data` narrows to the shape the
 * caller asked for rather than to the union.
 */
export function safeParseRules<S extends RuleShape>(
  shape: S,
  rules: unknown,
): z.ZodSafeParseResult<RulesForShape<S>> {
  return BY_SHAPE[shape].safeParse(rules) as z.ZodSafeParseResult<RulesForShape<S>>;
}
