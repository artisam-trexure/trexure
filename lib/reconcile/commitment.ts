import "server-only";

/**
 * Whether an on-chain event is the record of a payment (#325). `createPayment`
 * stores `proofHash` and sends the same value to the contract, so the two must be
 * equal. Used by both routes that confirm the on-chain leg: watch-onchain and the
 * chain webhook. The stored value is the reference; an event never changes it.
 */
import { recordAudit } from "../audit/log";
import { logger } from "../log";

type PaymentRecord = { id: string; tenantId: string; proofHash: string | null };
type ChainRecord = { txHash: string; proofHash: string; contractId?: string };

export type CommitmentCheck = "match" | "no-stored-commitment" | "wrong-commitment" | "wrong-contract";

/** `expectedContractId` is compared only when the event says which contract it came from. */
export function checkCommitment(
  payment: Pick<PaymentRecord, "proofHash">,
  event: Pick<ChainRecord, "proofHash" | "contractId">,
  expectedContractId: string,
): CommitmentCheck {
  if (event.contractId !== undefined && event.contractId !== expectedContractId) return "wrong-contract";
  // Nothing to compare with, so the event proves nothing about this payment.
  if (!payment.proofHash) return "no-stored-commitment";
  return event.proofHash === payment.proofHash ? "match" : "wrong-commitment";
}

/** Leave a trace of a refused event that a person can follow up. Both hashes are public. */
export async function reportCommitmentMismatch(args: {
  payment: PaymentRecord;
  event: ChainRecord;
  reason: Exclude<CommitmentCheck, "match">;
  source: "watcher" | "webhook";
}): Promise<void> {
  const { payment, event, reason, source } = args;
  const details = {
    reason,
    source,
    storedProofHash: payment.proofHash,
    eventProofHash: event.proofHash,
    txHash: event.txHash,
    ...(event.contractId ? { eventContractId: event.contractId } : {}),
  };
  logger.error({ paymentId: payment.id, ...details }, "on-chain record does not match the payment; not confirmed");
  await recordAudit({
    action: "payment.commitment_mismatch",
    tenantId: payment.tenantId,
    target: payment.id,
    metadata: details,
  });
}
