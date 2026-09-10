import "server-only";

import { prisma } from "@/lib/db";
import { AppError } from "@/lib/http/problem";
import type { StatutoryKind } from "@/lib/generated/prisma/client";
import type { StatutoryRules } from "./shapes";
import { parseRules, type RuleShape } from "./schema";

/**
 * Reading the statutory reference data (#229).
 *
 * `StatutoryRuleSet` is GLOBAL — deliberately not in `DIRECT_TENANT_MODELS`, so
 * it is read with the base `prisma` client and is visible to every tenant. There
 * is nothing tenant-specific about the SSS schedule.
 */

export type ResolvedRuleSet = {
  id: string;
  jurisdiction: string;
  kind: StatutoryKind;
  shape: "BRACKET_TABLE" | "PERCENTAGE_BOUNDED" | "PROGRESSIVE";
  version: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  source: string;
  rules: StatutoryRules;
};

/** A row as Prisma returns it: everything typed except the JSONB `rules`. */
type RuleSetRow = Omit<ResolvedRuleSet, "shape" | "rules"> & { shape: string; rules: unknown };

/**
 * Validate one row's `rules` against its `shape`, or refuse to serve it.
 *
 * A 422 rather than a 500: a malformed schedule is bad reference data, which the
 * operator can fix, not a bug in the request. The Zod message names the field
 * so whoever wrote the row can see which one.
 */
function hydrate(row: RuleSetRow): ResolvedRuleSet {
  const shape = row.shape as RuleShape;
  try {
    return { ...row, shape, rules: parseRules(shape, row.rules) };
  } catch (err) {
    throw new AppError(
      422,
      "Malformed statutory rules",
      `Rule set ${row.version} (${row.jurisdiction}/${row.kind}) does not match its declared ${shape} shape: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}

/**
 * The rule set in force for `(jurisdiction, kind)` on `asOf`.
 *
 * Effective-dating is the whole point: a payslip regenerated for March 2024 must
 * resolve the schedule that was in force in March 2024, not today's. A row is in
 * force when `effectiveFrom <= asOf` and `effectiveTo` is null or `>= asOf`;
 * where rows overlap, the latest `effectiveFrom` wins (a retroactive correction
 * inserted later supersedes what it corrects).
 */
export async function resolveRuleSet(
  jurisdiction: string,
  kind: StatutoryKind,
  asOf: Date,
): Promise<ResolvedRuleSet | null> {
  const row = await prisma.statutoryRuleSet.findFirst({
    where: {
      jurisdiction,
      kind,
      effectiveFrom: { lte: asOf },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: asOf } }],
    },
    orderBy: { effectiveFrom: "desc" },
  });
  return row ? hydrate(row) : null;
}

/**
 * Same, but throws rather than returning null. Payroll must never quietly skip a
 * statutory deduction because nobody loaded next year's table.
 */
export async function requireRuleSet(
  jurisdiction: string,
  kind: StatutoryKind,
  asOf: Date,
): Promise<ResolvedRuleSet> {
  const found = await resolveRuleSet(jurisdiction, kind, asOf);
  if (!found) {
    throw new AppError(
      422,
      "Missing statutory rules",
      `No ${kind} rule set is on file for ${jurisdiction} as of ${asOf.toISOString().slice(0, 10)}.`,
    );
  }
  return found;
}

/**
 * One row of the admin/audit listing: either a parsed rule set, or the reason it
 * could not be parsed.
 */
export type ListedRuleSet =
  | { ok: true; ruleSet: ResolvedRuleSet }
  | { ok: false; id: string; version: string; kind: StatutoryKind; shape: string; error: string };

/**
 * Every rule set for a jurisdiction, newest first — for an admin/audit view.
 *
 * Per-row rather than whole-list: a malformed row must stop payroll, which is
 * `resolveRuleSet`'s job and where the 422 lives. But this listing is the
 * surface an operator would use to FIND that row, so failing the whole call
 * would hide exactly what they came to look at.
 */
export async function listRuleSets(jurisdiction: string): Promise<ListedRuleSet[]> {
  const rows = await prisma.statutoryRuleSet.findMany({
    where: { jurisdiction },
    orderBy: [{ kind: "asc" }, { effectiveFrom: "desc" }],
  });
  return rows.map((row) => {
    try {
      return { ok: true as const, ruleSet: hydrate(row) };
    } catch (err) {
      return {
        ok: false as const,
        id: row.id,
        version: row.version,
        kind: row.kind,
        shape: row.shape,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
}

