import "server-only";
import type { Job } from "bullmq";
import { prisma } from "../../lib/db";
import { env } from "../../lib/env";
import { getContractEvents, operatorAddress, recentStartLedger } from "../../lib/stellar/client";
import { reconcileQueue, QUEUE } from "../../lib/queue";
import { checkCommitment, reportCommitmentMismatch } from "../../lib/reconcile/commitment";
import { finishUnclearSwap, recordSettledPayment } from "../../lib/settlement/finish";
import { MAX_WATCH_ATTEMPTS } from "../../lib/queue/watch-attempts";

export { MAX_WATCH_ATTEMPTS };

export const MAX_BACKOFF_MS = 60_000;

export function watchOnchainBackoff(attemptsMade: number): number {
  return Math.min(2 ** attemptsMade * 1000, MAX_BACKOFF_MS);
}

export async function processWatchOnchain(job: Job<{ paymentId: string }>): Promise<void> {
  const { paymentId } = job.data;
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: { legs: true, settlement: true },
  });
  if (!payment) return;
  if (payment.status === "SETTLED" || payment.status === "FAILED") return;

  // #322: a swap with an unclear outcome decides first whether there is a payment at all.
  if (payment.settlement?.status === "PENDING" && (await finishUnclearSwap(payment.settlement)) === "failed") return;

  const existing = payment.legs.find((l) => l.legType === "ONCHAIN");
  const contractId = existing?.contractId ?? env.ZK_CONTRACT_ID;
  // No ledger: the submission was sent but not confirmed. The RPC refuses a start at 0.
  // A payment that moved money is recorded after its swap, so that ledger finds the
  // event however long ago it was (#322).
  const startLedger = existing?.ledger || (await recentStartLedger(payment.settlement?.ledger));

  const events = await getContractEvents({
    contractId,
    topic: payment.intentId, // intent id is the on-chain join key, carried in the contract event topic/data (not a tx memo — Soroban rejects classic memos)
    startLedger,
  });
  // #285: the contract accepts any sender that authorizes the call, so anyone can
  // record an event for a known intent id under their own address. Only the
  // operator's events count. A sender-less event comes from a pre-#285 contract,
  // which cannot emit the new shape (and the new contract cannot emit the old one).
  const operator = operatorAddress();
  const own = events.filter((e) => e.sender === undefined || e.sender === operator);
  // #325: and only one that carries this payment's commitment.
  const match = own.find((e) => checkCommitment(payment, e, contractId) === "match");

  if (match) {
    await prisma.paymentLeg.upsert({
      where: { paymentId_legType: { paymentId, legType: "ONCHAIN" } },
      create: {
        paymentId,
        legType: "ONCHAIN",
        status: "CONFIRMED",
        txHash: match.txHash,
        ledger: match.ledger,
        contractId,
      },
      update: { status: "CONFIRMED", txHash: match.txHash, ledger: match.ledger },
    });
    await prisma.payment.update({
      where: { id: paymentId },
      data: { status: "ONCHAIN_CONFIRMED" },
    });
    await reconcileQueue.add(QUEUE.RECONCILE, { paymentId });
    return;
  }

  // #325: we recorded this intent with another commitment. The contract takes an
  // intent once, so no later event can put that right. This also ends a payment
  // that moved USDC; its settlement stays as it is, for a person to look at.
  const [mismatch] = own;
  if (mismatch) {
    const { count } = await prisma.payment.updateMany({
      where: { id: paymentId, status: { notIn: ["SETTLED", "FAILED"] } },
      data: { status: "FAILED" },
    });
    const reason = checkCommitment(payment, mismatch, contractId);
    if (count > 0 && reason !== "match") {
      await reportCommitmentMismatch({ payment, event: mismatch, reason, source: "watcher" });
    }
    return;
  }

  // No event of ours yet.
  if (payment.settlement) {
    // #322: the money has moved, so this is never given up as "no event".
    if ((await recordSettledPayment(payment, existing, events.length > 0)) === "failed") return;
    throw new Error(`watch-onchain: settled payment ${paymentId} is not confirmed on-chain yet`);
  }
  if (job.attemptsMade + 1 >= MAX_WATCH_ATTEMPTS) {
    await prisma.payment.update({ where: { id: paymentId }, data: { status: "FAILED" } });
    return;
  }
  throw new Error(
    `watch-onchain: no event for intent ${payment.intentId} (attempt ${job.attemptsMade + 1})`,
  );
}
