import "server-only";
import type { Job } from "bullmq";
import { settleUnfinishedWalletClaims } from "../../lib/receiver/claim-reconcile";
import { logger } from "../../lib/log";

/** Settle wallet claims the network applied but the recipient never retried. */
export async function processClaimReconcile(_job: Job): Promise<void> {
  const summary = await settleUnfinishedWalletClaims();
  if (summary.checked) logger.info(summary, "claim reconcile job complete");
}
