import "server-only";

import { rpc } from "@stellar/stellar-sdk";

import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/log";
import { recordAudit } from "@/lib/audit/log";
import { buildPoolWalletReceipt } from "@/lib/reconcile/receipt";
import { AppError } from "@/lib/http/problem";

/**
 * Reconciliation of SPP payouts locked as "outcome unknown" (#279).
 *
 * `createRailWithdraw` locks a claim (nullifier + mode set, state
 * PENDING_RECONCILIATION) when the CLI timed out mid-confirmation or failed
 * after logging a submitted tx. Re-opening it blindly would allow a double
 * payout; leaving it forever strands the receiver. So:
 *
 * - **worker** (`reconcileUnknownPayouts`, every few minutes): rows WITH a tx
 *   hash are decided from chain state — SUCCESS → settle exactly as the happy
 *   path would; FAILED (or never found once the tx can no longer land) →
 *   release the claim so the receiver can retry. Rows without a hash, or a
 *   bank-path payout (the off-ramp steps after the withdraw never ran), are
 *   left for an operator.
 * - **admin** (`settleLockedPayout` / `releaseLockedPayout`): the same two
 *   outcomes, taken deliberately by a platform admin, audited, with the
 *   release requiring the payment id to be retyped (dual-control-lite).
 *
 * Only the wallet path is auto-settled: the bank path's later steps
 * (corridor finalisation, off-ramp, fiat reconciliation) depend on custody
 * having received public XLM and are not replayable from here.
 */

export const PENDING = "PENDING_RECONCILIATION";
/** A submitted Stellar tx that Horizon has never seen after this long can no longer land (max ledger bounds are far shorter). */
export const NOT_FOUND_GRACE_MS = 30 * 60 * 1000;

export type LockedPayout = {
  id: string;
  tenantId: string;
  intentId: string;
  recipientRef: string;
  sourceAmount: string;
  sourceAsset: string;
  payoutMethod: string | null;
  sppPayoutMode: string | null;
  sppPayoutTxHash: string | null;
  sppPayoutLockedAt: Date | null;
};

export async function listLockedPayouts(): Promise<LockedPayout[]> {
  const rows = await prisma.payment.findMany({
    where: { sppPayoutState: PENDING },
    orderBy: { sppPayoutLockedAt: "asc" },
    select: {
      id: true, tenantId: true, intentId: true, recipientRef: true, sourceAmount: true, sourceAsset: true,
      payoutMethod: true, sppPayoutMode: true, sppPayoutTxHash: true, sppPayoutLockedAt: true,
    },
  });
  return rows.map((r) => ({ ...r, sourceAmount: r.sourceAmount.toString() }));
}

export function countLockedPayouts(): Promise<number> {
  return prisma.payment.count({ where: { sppPayoutState: PENDING } });
}

export type TxStatus =
  | { status: "SUCCESS"; ledger: number }
  | { status: "FAILED" }
  /** Genuinely never landed: Horizon (full history) says 404. Safe to release once the grace period has passed. */
  | { status: "NOT_FOUND" }
  /** Could not be determined — RPC doesn't retain it AND Horizon didn't answer. NEVER release on this. */
  | { status: "UNKNOWN" };

/**
 * Chain state of a tx. Soroban RPC only retains transactions for a short
 * window (hours on public endpoints) and answers `NOT_FOUND` for anything
 * older — which is exactly what a row locked during a worker outage looks
 * like. Treating that as "never landed" would release a claim that was in
 * fact paid (a double payout). So `NOT_FOUND` from RPC is confirmed against
 * **Horizon**, which keeps full history: 200 → the tx exists (success or
 * failure per `successful`), 404 → genuinely never landed. Any failure to
 * reach either source → `UNKNOWN`, which the worker never acts on.
 */
export async function lookupTx(txHash: string): Promise<TxStatus> {
  try {
    const server = new rpc.Server(env.STELLAR_RPC_URL, { allowHttp: env.STELLAR_RPC_URL.startsWith("http:") });
    const got = await server.getTransaction(txHash);
    if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) return { status: "SUCCESS", ledger: got.ledger ?? 0 };
    if (got.status === rpc.Api.GetTransactionStatus.FAILED) return { status: "FAILED" };
  } catch (err) {
    logger.warn({ txHash, err: err instanceof Error ? err.message : String(err) }, "spp.tx.lookup.rpc_failed");
  }
  return lookupTxOnHorizon(txHash);
}

/** Horizon has full history; a 404 here is the only evidence a submitted tx never landed. */
export async function lookupTxOnHorizon(txHash: string): Promise<TxStatus> {
  try {
    const res = await fetch(`${env.STELLAR_HORIZON_URL.replace(/\/$/, "")}/transactions/${txHash}`, { headers: { accept: "application/json" } });
    if (res.status === 404) return { status: "NOT_FOUND" };
    if (!res.ok) {
      logger.warn({ txHash, status: res.status }, "spp.tx.lookup.horizon_failed");
      return { status: "UNKNOWN" };
    }
    const body = (await res.json()) as { successful?: boolean; ledger?: number };
    return body.successful ? { status: "SUCCESS", ledger: body.ledger ?? 0 } : { status: "FAILED" };
  } catch (err) {
    logger.warn({ txHash, err: err instanceof Error ? err.message : String(err) }, "spp.tx.lookup.horizon_failed");
    return { status: "UNKNOWN" };
  }
}

/** Settle a locked WALLET payout that did land: ONCHAIN leg + SETTLED + receipt, same shape as the happy path. */
export async function settleLockedPayout(
  paymentId: string,
  tx: { txHash: string; ledger: number },
  actor: { source: "worker" } | { source: "admin"; userId: string; ip?: string },
): Promise<void> {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment || payment.sppPayoutState !== PENDING) throw new AppError(404, "Not found", "No locked SPP payout with that id.");
  if (payment.payoutMethod === "POOL_BANK") {
    throw new AppError(409, "Bank payout", "Bank-path payouts cannot be auto-settled: the off-ramp steps after the withdraw never ran. Release the claim or complete it manually.");
  }
  // A row that recorded its submitted tx can only be settled against THAT tx; an
  // operator-supplied hash is accepted only for rows that never got one.
  if (payment.sppPayoutTxHash && payment.sppPayoutTxHash !== tx.txHash) {
    throw new AppError(409, "Tx hash mismatch", `This payout recorded tx ${payment.sppPayoutTxHash.slice(0, 8)}…; it cannot be settled against a different transaction.`);
  }
  await prisma.$transaction([
    prisma.paymentLeg.upsert({
      where: { paymentId_legType: { paymentId, legType: "ONCHAIN" } },
      create: { paymentId, legType: "ONCHAIN", status: "CONFIRMED", txHash: tx.txHash, ledger: tx.ledger, contractId: env.SPP_POOL_CONTRACT_ID },
      update: { status: "CONFIRMED", txHash: tx.txHash, ledger: tx.ledger, contractId: env.SPP_POOL_CONTRACT_ID },
    }),
    prisma.payment.update({
      where: { id: paymentId },
      data: { status: "SETTLED", sppPayoutState: null, sppPayoutTxHash: tx.txHash, sppPayoutLockedAt: null },
    }),
  ]);
  await buildPoolWalletReceipt(paymentId);
  await recordAudit({
    action: "spp.payout.reconciled.settled",
    tenantId: payment.tenantId,
    userId: actor.source === "admin" ? actor.userId : undefined,
    target: paymentId,
    metadata: { txHash: tx.txHash, ledger: tx.ledger, by: actor.source },
    ...(actor.source === "admin" && actor.ip ? { ip: actor.ip } : {}),
  });
  logger.info({ paymentId, txHash: tx.txHash, by: actor.source }, "spp.payout.reconciled.settled");
}

/** Release a locked payout that did NOT land: clear the claim so the receiver can claim again. */
export async function releaseLockedPayout(
  paymentId: string,
  actor: { source: "worker"; reason: string } | { source: "admin"; userId: string; reason: string; ip?: string },
): Promise<void> {
  const released = await prisma.payment.updateMany({
    where: { id: paymentId, sppPayoutState: PENDING, status: { not: "SETTLED" } },
    data: { poolNullifierHash: null, sppPayoutMode: null, sppPayoutState: null, sppPayoutTxHash: null, sppPayoutLockedAt: null },
  });
  if (released.count !== 1) throw new AppError(404, "Not found", "No locked SPP payout with that id.");
  const payment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId }, select: { tenantId: true } });
  await recordAudit({
    action: "spp.payout.reconciled.released",
    tenantId: payment.tenantId,
    userId: actor.source === "admin" ? actor.userId : undefined,
    target: paymentId,
    metadata: { reason: actor.reason, by: actor.source },
    ...(actor.source === "admin" && actor.ip ? { ip: actor.ip } : {}),
  });
  logger.warn({ paymentId, reason: actor.reason, by: actor.source }, "spp.payout.reconciled.released");
}

export type ReconcileSummary = { checked: number; settled: number; released: number; left: number };

/** The worker pass. Never throws for one bad row; RPC failures leave the row for the next pass. */
export async function reconcileUnknownPayouts(now: () => number = Date.now): Promise<ReconcileSummary> {
  const rows = await listLockedPayouts();
  const summary: ReconcileSummary = { checked: rows.length, settled: 0, released: 0, left: 0 };
  for (const row of rows) {
    try {
      if (!row.sppPayoutTxHash || row.payoutMethod === "POOL_BANK") {
        summary.left += 1; // needs a human: no hash to check, or a bank path we can't replay
        continue;
      }
      const tx = await lookupTx(row.sppPayoutTxHash);
      if (tx.status === "SUCCESS") {
        await settleLockedPayout(row.id, { txHash: row.sppPayoutTxHash, ledger: tx.ledger }, { source: "worker" });
        summary.settled += 1;
      } else if (tx.status === "FAILED") {
        await releaseLockedPayout(row.id, { source: "worker", reason: "tx FAILED on-chain" });
        summary.released += 1;
      } else if (tx.status === "NOT_FOUND" && row.sppPayoutLockedAt && now() - row.sppPayoutLockedAt.getTime() > NOT_FOUND_GRACE_MS) {
        // Horizon (full history) has never seen it and it can no longer land.
        await releaseLockedPayout(row.id, { source: "worker", reason: "tx never found on Horizon within grace period" });
        summary.released += 1;
      } else {
        summary.left += 1; // NOT_FOUND inside grace, or UNKNOWN (never act on doubt)
      }
    } catch (err) {
      logger.warn({ paymentId: row.id, err: err instanceof Error ? err.message : String(err) }, "spp.payout.reconcile.row_failed");
      summary.left += 1;
    }
  }
  if (rows.length) logger.info(summary, "spp.payout.reconcile.pass");
  return summary;
}
