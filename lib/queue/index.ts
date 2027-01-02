import "server-only";

import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { env } from "../env";
import { MAX_WATCH_ATTEMPTS } from "./watch-attempts";

/** Frozen job-name constants (see 0000-roadmap.md cross-phase contract). */
export const QUEUE = {
  WATCH_ONCHAIN: "watch-onchain",
  RECONCILE: "reconcile",
  /** #279: periodic pass over SPP payouts locked as "outcome unknown". */
  SPP_RECONCILE_UNKNOWN: "spp-reconcile-unknown",
  /** Periodic pass over wallet claims that were sent but not confirmed. */
  CLAIM_RECONCILE: "claim-reconcile",
  /** #322: periodic pass over payments whose USDC moved but that are not confirmed. */
  SETTLEMENT_RECONCILE: "settlement-reconcile",
} as const;

/**
 * Single shared ioredis connection for all BullMQ queues.
 * `maxRetriesPerRequest: null` is required by BullMQ for blocking commands.
 */
export const redisConnection: Redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null,
});

const defaultJobOptions = {
  attempts: 5,
  backoff: { type: "exponential", delay: 2000 },
  removeOnComplete: 1000,
  removeOnFail: 5000,
} as const;

export const watchOnchainQueue: Queue<{ paymentId: string }> = new Queue<{ paymentId: string }>(
  QUEUE.WATCH_ONCHAIN,
  {
    connection: redisConnection,
    // As many tries as the job counts to, or it never gets to mark a payment FAILED.
    // "custom" = the worker's watchOnchainBackoff.
    defaultJobOptions: { ...defaultJobOptions, attempts: MAX_WATCH_ATTEMPTS, backoff: { type: "custom" } },
  },
);

export const reconcileQueue: Queue<{ paymentId: string }> = new Queue<{ paymentId: string }>(
  QUEUE.RECONCILE,
  { connection: redisConnection, defaultJobOptions },
);

export const sppReconcileQueue: Queue<Record<string, never>> = new Queue<Record<string, never>>(
  QUEUE.SPP_RECONCILE_UNKNOWN,
  { connection: redisConnection, defaultJobOptions: { ...defaultJobOptions, attempts: 1 } },
);

/** Every 5 minutes (a BullMQ job scheduler; upserting the same id again is safe). */
export const SPP_RECONCILE_EVERY_MS = 5 * 60 * 1000;
const SPP_RECONCILE_SCHEDULER_ID = "spp-reconcile-unknown";
export async function scheduleSppReconcile(): Promise<void> {
  // BullMQ 5's repeatable for this job survives in Redis under a hashed key and
  // would keep running next to this one, so drop every other schedule first.
  for (const s of await sppReconcileQueue.getJobSchedulers()) {
    if (s.key !== SPP_RECONCILE_SCHEDULER_ID) await sppReconcileQueue.removeJobScheduler(s.key);
  }
  await sppReconcileQueue.upsertJobScheduler(
    SPP_RECONCILE_SCHEDULER_ID,
    { every: SPP_RECONCILE_EVERY_MS },
    { name: "pass" },
  );
}

export const claimReconcileQueue: Queue<Record<string, never>> = new Queue<Record<string, never>>(
  QUEUE.CLAIM_RECONCILE,
  { connection: redisConnection, defaultJobOptions: { ...defaultJobOptions, attempts: 1 } },
);

export async function scheduleClaimReconcile(): Promise<void> {
  await claimReconcileQueue.upsertJobScheduler(QUEUE.CLAIM_RECONCILE, { every: 5 * 60 * 1000 }, { name: "pass" });
}

export const settlementReconcileQueue: Queue<Record<string, never>> = new Queue<Record<string, never>>(
  QUEUE.SETTLEMENT_RECONCILE,
  { connection: redisConnection, defaultJobOptions: { ...defaultJobOptions, attempts: 1 } },
);

export async function scheduleSettlementReconcile(): Promise<void> {
  await settlementReconcileQueue.upsertJobScheduler(
    QUEUE.SETTLEMENT_RECONCILE,
    { every: 5 * 60 * 1000 },
    { name: "pass" },
  );
}
