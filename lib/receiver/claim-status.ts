/**
 * Recipient-facing claim status (#190, part of #184). Maps the internal
 * `Payment.status` enum to the three stages a claimant actually cares about —
 * pending → claimed → paid — plus a failed stage. Presentational only and a
 * pure string map (no server/Prisma imports) so both the client claim
 * confirmation and the receiver inbox can share it.
 */
export type RecipientStage = "pending" | "claimed" | "paid" | "failed";

export type RecipientStatus = { stage: RecipientStage; label: string };

/**
 * @param paymentStatus raw `Payment.status` ("PENDING" | "ONCHAIN_CONFIRMED" |
 *   "RECONCILING" | "SETTLED" | "FAILED" | …)
 * @param opts.claimed  whether the recipient already claimed (Notification.claimedAt)
 */
export function recipientStatus(
  paymentStatus: string,
  opts?: { claimed?: boolean },
): RecipientStatus {
  switch (paymentStatus) {
    case "SETTLED":
      return { stage: "paid", label: "Paid" };
    case "ONCHAIN_CONFIRMED":
    case "RECONCILING":
      // Withdrawn on-chain; the fiat leg is settling to the bank account.
      return { stage: "claimed", label: "Cashing out" };
    case "FAILED":
      return { stage: "failed", label: "Failed" };
    default:
      // PENDING / DRAFT and anything else: claimed if the recipient acted, else
      // still waiting to be claimed.
      return opts?.claimed
        ? { stage: "claimed", label: "Claimed" }
        : { stage: "pending", label: "Ready to claim" };
  }
}
