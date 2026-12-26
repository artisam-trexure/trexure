import "server-only";

import { Address, Networks, TransactionBuilder, scValToNative } from "@stellar/stellar-sdk";

import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/log";
import { buildPoolWalletReceipt } from "@/lib/reconcile/receipt";
import { markNotificationsClaimedForPayment } from "@/lib/receiver/notifications";
import { track } from "../analytics";

/**
 * Settles wallet claims that were sent but not confirmed in time, when the
 * recipient does not come back to retry (they already have the money).
 *
 * `submitClaim` leaves such a claim open, with the withdraw's hash on a PENDING
 * ONCHAIN leg. If the network applied that withdraw, it is settled here just as
 * the retry would have done. Anything else is left as it is: the claim is still
 * open, so the recipient can simply claim again.
 *
 * Bank claims are not covered. Their payout still has to be made, and the bank
 * details are not stored. The SPP rail has its own pass (lib/spp/reconcile.ts).
 */

/** A claim not settled after this long never landed; stop asking about it. */
const LOOK_BACK_MS = 7 * 24 * 60 * 60 * 1000;

export async function settleUnfinishedWalletClaims(): Promise<{ checked: number; settled: number }> {
  const rows = await prisma.payment.findMany({
    where: {
      rail: "TREXURE_POOL",
      payoutMethod: "POOL_WALLET",
      poolCommitment: { not: null },
      poolNullifierHash: null,
      status: { not: "SETTLED" },
      updatedAt: { gte: new Date(Date.now() - LOOK_BACK_MS) },
      legs: { some: { legType: "ONCHAIN", status: "PENDING", txHash: { not: null } } },
    },
    select: { id: true, tenantId: true, legs: { where: { legType: "ONCHAIN" }, select: { txHash: true, contractId: true } } },
  });

  let settled = 0;
  for (const { id, tenantId, legs } of rows) {
    const { txHash, contractId } = legs[0] ?? {};
    if (!txHash || !contractId) continue;
    try {
      const withdraw = await findAppliedWithdraw(txHash, contractId);
      if (!withdraw || !(await settle(id, txHash, withdraw))) continue;
      settled += 1;
      logger.info({ paymentId: id, txHash }, "unretried wallet claim settled");
      track("claim_completed", { tenantId }, { method: "wallet" });
      await buildPoolWalletReceipt(id);
      await markNotificationsClaimedForPayment(id);
    } catch (err) {
      // One bad row must not stop the others.
      logger.warn({ paymentId: id, txHash, err }, "could not settle an unretried wallet claim");
    }
  }
  return { checked: rows.length, settled };
}

type AppliedWithdraw = { ledger: number; nullifierHash: string };

/**
 * The withdraw `txHash` made from pool `contractId`, or null when the network
 * did not apply one. Asks Horizon, which keeps the full history: the RPC forgets
 * transactions, and the worker may have been down for a while. The nullifier is
 * read from the transaction because the note is never stored.
 */
async function findAppliedWithdraw(txHash: string, contractId: string): Promise<AppliedWithdraw | null> {
  const res = await fetch(`${env.STELLAR_HORIZON_URL.replace(/\/$/, "")}/transactions/${txHash}`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Horizon answered ${res.status}`);
  const body = (await res.json()) as { successful: boolean; ledger: number; envelope_xdr: string };
  if (!body.successful) return null;

  const tx = TransactionBuilder.fromXDR(body.envelope_xdr, Networks.TESTNET);
  const op = tx.operations[0];
  if (op?.type !== "invokeHostFunction") throw new Error("not a contract call");
  const call = op.func.invokeContract();
  if (Address.fromScAddress(call.contractAddress()).toString() !== contractId || call.functionName().toString() !== "withdraw") {
    throw new Error("not a withdraw from this pool");
  }
  // withdraw(neg_a, b, c, root, nullifier_hash, …), see zk/verifier/src/pool.rs
  const arg = call.args()[4];
  const nullifier: unknown = arg && scValToNative(arg);
  if (!(nullifier instanceof Uint8Array) || nullifier.length !== 32) throw new Error("no nullifier in the withdraw");
  return { ledger: body.ledger, nullifierHash: "0x" + Buffer.from(nullifier).toString("hex") };
}

/** False when the claim changed since it was read: the recipient retried, and that attempt decides. */
async function settle(paymentId: string, txHash: string, withdraw: AppliedWithdraw): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.payment.updateMany({
      where: {
        id: paymentId,
        payoutMethod: "POOL_WALLET",
        poolNullifierHash: null,
        status: { not: "SETTLED" },
        legs: { some: { legType: "ONCHAIN", status: "PENDING", txHash } },
      },
      data: { status: "SETTLED", poolNullifierHash: withdraw.nullifierHash },
    });
    if (count === 0) return false;
    await tx.paymentLeg.update({
      where: { paymentId_legType: { paymentId, legType: "ONCHAIN" } },
      data: { status: "CONFIRMED", ledger: withdraw.ledger },
    });
    return true;
  });
}
