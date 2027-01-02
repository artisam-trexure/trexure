import "server-only";

/**
 * Finishing a USDC payment whose request could not (#322). Run by watch-onchain:
 * first settle what became of an unclear swap, then record the commitment if
 * that is still missing. Both throw when the network cannot be asked, so the job
 * tries again, and neither ever sends the swap a second time.
 */
import { prisma } from "../db";
import { env } from "../env";
import { logger } from "../log";
import { buildAndSubmitPrivatePayment } from "../stellar/client";
import { IntentAlreadyRecordedError } from "../stellar/contract-errors";
import { TransactionOutcomeUnknownError } from "../stellar/submit";
import type { Payment, PaymentLeg, PaymentSettlement } from "../generated/prisma/client";
import { lookupPathPayment } from "./path-payment-send";

/** Look the swap up by hash and store the answer. A swap that never happened fails the payment. */
export async function finishUnclearSwap(settlement: PaymentSettlement): Promise<"applied" | "failed"> {
  const { paymentId, txHash } = settlement;
  if (!txHash) throw new Error(`settlement of payment ${paymentId} has no transaction hash`);

  // The row is written after the transaction is signed, and its validity runs from
  // then, so it has expired once that long has passed since the row was created.
  const found = await lookupPathPayment(txHash, settlement.createdAt);
  if (found.status === "unavailable") {
    logger.warn({ paymentId, txHash, outcome: "unavailable" }, "could not look the USDC settlement up yet");
    throw new Error(`settlement ${txHash} of payment ${paymentId} could not be looked up yet`);
  }
  if (found.status === "applied") {
    await prisma.paymentSettlement.update({
      where: { paymentId },
      data: { status: "CONFIRMED", ledger: found.ledger, amountReceived: found.receivedAmount },
    });
    logger.info({ paymentId, txHash, ledger: found.ledger, outcome: "confirmed" }, "unclear USDC settlement was applied");
    return "applied";
  }
  await prisma.$transaction([
    prisma.paymentSettlement.update({ where: { paymentId }, data: { status: "FAILED" } }),
    prisma.paymentLeg.updateMany({ where: { paymentId, legType: "ONCHAIN" }, data: { status: "FAILED" } }),
    prisma.payment.update({ where: { id: paymentId }, data: { status: "FAILED" } }),
  ]);
  logger.warn({ paymentId, txHash, reason: found.reason, outcome: "failed" }, "unclear USDC settlement was not applied");
  return "failed";
}

/**
 * Record the commitment of a payment whose USDC has moved, unless a transaction
 * that did so is already known. The contract takes an intent only once, so
 * trying again is safe. `foreignEvent`: the contract has an event for this
 * intent that is not ours; if it then refuses the intent, someone else recorded
 * it, ours never can be, and the payment fails.
 */
export async function recordSettledPayment(
  payment: Payment,
  leg: PaymentLeg | undefined,
  foreignEvent: boolean,
): Promise<"waiting" | "failed"> {
  if (leg?.ledger) return "waiting"; // applied; its event has not shown up yet
  const { id: paymentId, intentId } = payment;
  const legKey = { paymentId_legType: { paymentId, legType: "ONCHAIN" as const } };
  try {
    const { txHash, ledger, contractId } = await buildAndSubmitPrivatePayment({
      intentId,
      amount: payment.sourceAmount.toString(),
      sourceAsset: payment.sourceAsset,
      commitment: payment.proofHash!,
    });
    await prisma.paymentLeg.update({ where: legKey, data: { txHash, ledger, contractId } });
    logger.info({ paymentId, txHash, ledger, outcome: "recorded" }, "commitment of a settled payment recorded");
  } catch (err) {
    if (err instanceof TransactionOutcomeUnknownError) {
      await prisma.paymentLeg.update({ where: legKey, data: { txHash: err.txHash } });
    }
    if (!(err instanceof IntentAlreadyRecordedError)) throw err;
    if (!foreignEvent) return "waiting"; // probably an earlier attempt of ours
    await prisma.payment.update({ where: { id: paymentId }, data: { status: "FAILED" } });
    logger.error(
      { paymentId, intentId, contractId: env.ZK_CONTRACT_ID, outcome: "foreign-commitment" },
      "USDC settled, but the intent is recorded with a commitment that is not ours",
    );
    return "failed";
  }
  return "waiting";
}
