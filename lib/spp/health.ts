import "server-only";

import { env } from "@/lib/env";
import { logger } from "@/lib/log";
import { sppOverview } from "./cli";
import { countLockedPayouts } from "./reconcile";

/**
 * SPP readiness for /api/health (#267): `null` when the rail is off (not a
 * dependency), `true` when the operator can reach the pool and is registered,
 * `false` otherwise.
 *
 * A probe is a full `spp overview` (indexer sync), so it is memoised: one
 * in-flight invocation shared by concurrent probes, result cached for
 * `HEALTH_TTL_MS`, and a short per-probe ceiling — on timeout the last known
 * value is returned rather than blocking the response or stacking `spp`
 * processes on the operator's SQLite wallet.
 */
export const HEALTH_TTL_MS = 60_000;
export const HEALTH_TIMEOUT_MS = 10_000;

let cached: { value: boolean; at: number } | null = null;
let inFlight: Promise<boolean> | null = null;

/** Test hook. */
export function _resetSppHealthCache(): void {
  cached = null;
  inFlight = null;
}

async function probe(timeoutMs: number): Promise<boolean> {
  const o = await sppOverview({ timeoutMs });
  const pool = o.pools.find((p) => p.pool_contract_id === env.SPP_POOL_CONTRACT_ID);
  return Boolean(pool) && o.registered;
}

export async function sppHealth(opts: { timeoutMs?: number; now?: () => number } = {}): Promise<boolean | null> {
  if (!env.ENABLE_SPP_RAIL) return null;
  const now = opts.now ?? Date.now;
  if (cached && now() - cached.at < HEALTH_TTL_MS) return cached.value;

  if (!inFlight) {
    inFlight = probe(opts.timeoutMs ?? HEALTH_TIMEOUT_MS)
      .then((v) => {
        cached = { value: v, at: now() };
        return v;
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        const timedOut = /timed out/i.test(message);
        logger.warn({ err: message, timedOut }, "spp.health.failed");
        // A slow sync is not "down": keep reporting the last known value.
        if (timedOut && cached) return cached.value;
        cached = { value: false, at: now() };
        return false;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

/** #279: payouts locked as "outcome unknown" (null when the rail is off). Degraded when any is older than an hour. */
export async function sppPendingReconciliation(): Promise<{ count: number; stale: boolean } | null> {
  if (!env.ENABLE_SPP_RAIL) return null;
  try {
    const count = await countLockedPayouts();
    if (count === 0) return { count, stale: false };
    const { prisma } = await import("@/lib/db");
    const oldest = await prisma.payment.findFirst({
      where: { sppPayoutState: "PENDING_RECONCILIATION" },
      orderBy: { sppPayoutLockedAt: "asc" },
      select: { sppPayoutLockedAt: true },
    });
    const stale = !!oldest?.sppPayoutLockedAt && Date.now() - oldest.sppPayoutLockedAt.getTime() > 60 * 60 * 1000;
    return { count, stale };
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "spp.pending_reconciliation.failed");
    return null;
  }
}
