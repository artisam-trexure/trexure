import "server-only";
import type { Job } from "bullmq";
import { prisma } from "../../lib/db";
import { QUEUE, watchOnchainQueue } from "../../lib/queue";
import { logger } from "../../lib/log";

/** By now the payment's own watch-onchain job has used up its attempts. */
const STALE_MS = 15 * 60 * 1000;
/** Contract events are gone from the RPC after about 7 days. */
const LOOK_BACK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Give payments that moved USDC but are not confirmed another round of
 * watch-onchain (#322), for example after a long network outage. The job id
 * keeps it to one waiting or running round per payment.
 */
export async function processSettlementReconcile(_job: Job): Promise<void> {
  const now = Date.now();
  const rows = await prisma.payment.findMany({
    where: {
      status: { in: ["PENDING", "SWEPT_IN"] },
      settlement: { isNot: null },
      createdAt: { gte: new Date(now - LOOK_BACK_MS), lte: new Date(now - STALE_MS) },
    },
    select: { id: true },
  });
  for (const { id } of rows) {
    await watchOnchainQueue.add(
      QUEUE.WATCH_ONCHAIN,
      { paymentId: id },
      { jobId: `settlement-${id}`, removeOnComplete: true, removeOnFail: true },
    );
  }
  if (rows.length) logger.warn({ count: rows.length }, "unconfirmed settled payments queued again");
}
