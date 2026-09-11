import "server-only";
import type { Job } from "bullmq";
import { env } from "../../lib/env";
import { reconcileUnknownPayouts } from "../../lib/spp/reconcile";
import { logger } from "../../lib/log";

/** #279: settle or release SPP payouts locked as "outcome unknown" from chain state. No-op when the rail is off. */
export async function processSppReconcile(_job: Job): Promise<void> {
  if (!env.ENABLE_SPP_RAIL) return;
  const summary = await reconcileUnknownPayouts();
  if (summary.checked) logger.info(summary, "spp reconcile job complete");
}
