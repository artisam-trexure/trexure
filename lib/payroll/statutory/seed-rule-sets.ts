import type { Prisma } from "@/lib/generated/prisma/client";

import { PH_RULE_SETS } from "./ph-rule-sets";

/**
 * Idempotent upsert of the seeded PH schedules (#229), keyed on the natural key
 * `(jurisdiction, kind, effectiveFrom)` so re-running the seed — including a
 * Demo Replay reset — neither duplicates rows nor lets them drift.
 *
 * Takes the client rather than importing one: `prisma/seed.ts` builds its own
 * `PrismaClient`, and this module must stay importable from both there and the
 * app (so it carries no `server-only`).
 */
type RuleSetUpsertClient = {
  statutoryRuleSet: {
    upsert(args: Prisma.StatutoryRuleSetUpsertArgs): Promise<unknown>;
  };
};

export async function seedPhStatutoryRuleSets(db: RuleSetUpsertClient): Promise<number> {
  for (const set of PH_RULE_SETS) {
    const data = {
      shape: set.shape,
      version: set.version,
      effectiveTo: set.effectiveTo,
      source: set.source,
      rules: set.rules,
    };
    await db.statutoryRuleSet.upsert({
      where: {
        jurisdiction_kind_effectiveFrom: {
          jurisdiction: set.jurisdiction,
          kind: set.kind,
          effectiveFrom: set.effectiveFrom,
        },
      },
      create: {
        jurisdiction: set.jurisdiction,
        kind: set.kind,
        effectiveFrom: set.effectiveFrom,
        ...data,
      },
      update: data,
    });
  }
  return PH_RULE_SETS.length;
}
