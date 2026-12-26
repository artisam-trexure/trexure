import "server-only";

import { prisma } from "@/lib/db";
import { AppError } from "@/lib/http/problem";
import { parseNote, type Note } from "@/lib/pool/note";
import { createRailWithdraw, custodyAddress, explorerUrl } from "@/lib/pool/service";
import { appliedInLedger } from "@/lib/stellar/client";
import { TransactionOutcomeUnknownError } from "@/lib/stellar/submit";
import { env } from "@/lib/env";
import { poolContractId } from "@/lib/pool/sync";
import { triggerMockPayout } from "@/lib/anchor/mock";
import { tryReconcile } from "@/lib/reconcile/matcher";
import { quoteTargetAmount } from "@/lib/fx";
import { buildPoolWalletReceipt, type PoolReceipt, type Receipt } from "@/lib/reconcile/receipt";
import { markNotificationsClaimedForPayment } from "@/lib/receiver/notifications";
import { logger } from "@/lib/log";
import type { Prisma } from "@/lib/generated/prisma/client";
import type { ClaimInput, ClaimBankPayout } from "@/lib/validation/pool";
import { track } from "../analytics";

/**
 * Receiver claim dispatch (P3–P5). Validates + routes:
 * - wallet (P4, #86): a pool withdraw straight to the address — the tx IS
 *   settlement (on-chain-only receipt).
 * - bank (P5, #87): withdraw into custody (ONCHAIN leg) + a mock PDAX off-ramp
 *   (FIAT leg) that reconcile by `intentId` into a SETTLED payment + fiat receipt.
 *
 * The note is a bearer credential — parsed defensively here, never logged.
 */
export type ClaimResult = {
  method: "wallet" | "bank";
  txHash: string;
  explorerUrl: string;
  paymentId?: string;
  receipt?: PoolReceipt | Receipt;
};

// Off-ramp corridor for pool bank claims (until real PDAX, #69).
const OFFRAMP_CURRENCY = "PHP";

/** Public field as stored on the disbursement `Payment` (see lib/pool/deposit.ts). */
const hex32 = (x: bigint): string => "0x" + x.toString(16).padStart(64, "0");

/**
 * How the claimant proved they may claim.
 * - `receiverId`: the signed-in `Receiver`, or null for a link-only claimant
 *   (#184) who never created an account — the payment then settles unattributed.
 * - `paymentId`: set when authorization came from an emailed claim link. The
 *   claim is then BOUND to that payment: a link holder who somehow obtains a
 *   different note still cannot spend it here.
 */
export type ClaimAuth = { receiverId: string | null; paymentId?: string };

export async function submitClaim(auth: ClaimAuth, input: ClaimInput): Promise<ClaimResult> {
  const { note, payment } = await resolveClaimablePayment(auth, input.note);
  const { payout } = input;

  // An earlier attempt may have moved the money without being confirmed. If so,
  // finish that payout, whatever this request asks for: paying again is wrong.
  const earlier = await findEarlierWithdraw(payment);
  if (earlier?.method === "bank" && payout.method === "wallet") {
    throw new AppError(409, "Bank claim in progress", "Your earlier bank claim went through on-chain. Choose bank payout again to finish it.");
  }

  let result: ClaimResult;
  if (payout.method === "wallet" || earlier?.method === "wallet") {
    const withdraw =
      earlier?.withdraw ??
      (await withdrawOnce(payment, "POOL_WALLET", {
        note: input.note,
        recipient: payout.method === "wallet" ? payout.address : "",
        receiverId: auth.receiverId,
      }));
    result = await settleWalletClaim(auth, note, payment, withdraw);
  } else {
    // Withdraw into custody (the server/relayer account holds the XLM while the
    // off-ramp settles). Rejected on-chain if the nullifier is spent.
    const withdraw =
      earlier?.withdraw ??
      (await withdrawOnce(payment, "POOL_BANK", { note: input.note, recipient: custodyAddress(), forcePublic: true }));
    result = await settleBankClaim(auth, note, payment, withdraw, payout);
  }

  // #82: a successful claim clears any in-app notification for this disbursement
  // (unread badge drops, inbox shows "claimed"). Best-effort — never fail an
  // already-settled claim on a notification bookkeeping error.
  await markNotificationsClaimedForPayment(payment.id).catch((err: unknown) =>
    logger.warn({ err, paymentId: payment.id }, "failed to clear claim notifications"),
  );
  track("claim_completed", { tenantId: payment.tenantId }, { method: result.method });
  return result;
}

type Withdraw = { txHash: string; ledger: number; explorerUrl: string };

/**
 * A withdraw that an earlier attempt sent without learning the outcome, if the
 * network did apply it. `withdrawOnce` left its hash on a PENDING ONCHAIN leg.
 * Null = none, or it was not applied, so withdrawing again is right (and if the
 * RPC is merely behind, the spent nullifier makes the contract refuse).
 */
async function findEarlierWithdraw(
  payment: ClaimablePayment,
): Promise<{ method: "wallet" | "bank"; withdraw: Withdraw } | null> {
  const leg = payment.legs.find((l) => l.legType === "ONCHAIN" && l.status === "PENDING");
  if (!leg?.txHash) return null;
  const ledger = await appliedInLedger(leg.txHash);
  if (ledger === null) return null;
  return {
    method: payment.payoutMethod === "POOL_BANK" ? "bank" : "wallet",
    withdraw: { txHash: leg.txHash, ledger, explorerUrl: explorerUrl(leg.txHash) },
  };
}

/**
 * Real ZK withdraw. When it was sent but its outcome is unknown, the hash and
 * where the money was going are kept, so the next attempt can pick it up.
 * (The SPP rail has its own outcome-unknown lock, see createRailWithdraw.)
 */
async function withdrawOnce(
  payment: ClaimablePayment,
  payoutMethod: "POOL_WALLET" | "POOL_BANK",
  args: { note: string; recipient: string; receiverId?: string | null; forcePublic?: boolean },
): Promise<Withdraw> {
  try {
    return await createRailWithdraw({ payment, ...args });
  } catch (err) {
    if (!(err instanceof TransactionOutcomeUnknownError)) throw err;
    const { txHash } = err;
    await prisma.$transaction(async (tx) => {
      // Not if another attempt has settled the claim in the meantime.
      const { count } = await tx.payment.updateMany({
        where: { id: payment.id, poolNullifierHash: null, status: { not: "SETTLED" } },
        // The receiver too, for the worker that settles a claim nobody retries (claim-reconcile.ts).
        data: { payoutMethod, receiverId: args.receiverId },
      });
      if (count === 0) return;
      const leg = { status: "PENDING" as const, txHash, ledger: null, contractId: poolContractId() };
      await tx.paymentLeg.upsert({
        where: { paymentId_legType: { paymentId: payment.id, legType: "ONCHAIN" } },
        create: { paymentId: payment.id, legType: "ONCHAIN", ...leg },
        update: leg,
      });
    });
    logger.error({ paymentId: payment.id, txHash }, "claim withdraw sent but not confirmed");
    throw new AppError(
      502,
      "Claim not confirmed yet",
      "Your claim was sent, but the network has not confirmed it. Please claim again in a minute: this finishes the same payout and never pays twice.",
    );
  }
}

/**
 * Resolve the disbursement a note points at and check it is still claimable.
 *
 * When `auth.paymentId` is set (a claim-link grant, #184) the note MUST resolve
 * to that same payment — the link authorizes one payout, not "any note the
 * bearer can get hold of". Reported as 404 rather than 403 so a link holder
 * can't use the response to probe which notes exist.
 */
async function resolveClaimablePayment(auth: ClaimAuth, noteString: string) {
  const note = parseNote(noteString);
  const commitment = hex32(note.commitment);

  const payment = await prisma.payment.findFirst({ where: { poolCommitment: commitment }, include: { legs: true } });
  if (!payment || (auth.paymentId && payment.id !== auth.paymentId)) {
    throw new AppError(404, "Unknown note", "No disbursement matches this note.");
  }
  if (payment.status === "SETTLED" || payment.poolNullifierHash) {
    throw new AppError(409, "Already claimed", "This note has already been claimed.");
  }
  return { note, payment };
}
type ClaimablePayment = Awaited<ReturnType<typeof resolveClaimablePayment>>["payment"];

/**
 * Write the confirmed ONCHAIN leg and mark the note spent, once. Two requests can
 * both pick up the same earlier withdraw, where the contract no longer stops the
 * second one, so the row decides: only one goes on to pay out. (On SPP
 * createRailWithdraw has already marked the row.)
 */
async function recordWithdraw(
  payment: ClaimablePayment,
  note: Note,
  withdraw: Withdraw,
  data: Prisma.PaymentUncheckedUpdateManyInput,
): Promise<void> {
  const isSpp = payment.rail === "SPP";
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.payment.updateMany({
      where: { id: payment.id, ...(isSpp ? {} : { poolNullifierHash: null }) },
      data: { ...data, poolNullifierHash: hex32(note.nullifierHash) },
    });
    if (count !== 1) throw new AppError(409, "Already claimed", "This note has already been claimed.");
    const leg = { status: "CONFIRMED" as const, txHash: withdraw.txHash, ledger: withdraw.ledger };
    await tx.paymentLeg.upsert({
      where: { paymentId_legType: { paymentId: payment.id, legType: "ONCHAIN" } },
      create: { paymentId: payment.id, legType: "ONCHAIN", ...leg, contractId: isSpp ? env.SPP_POOL_CONTRACT_ID : poolContractId() },
      update: leg,
    });
  });
}

/**
 * P4 (#86) — wallet claim, after the pool withdraw straight to the address (the
 * tx IS settlement — Rail A): write the ONCHAIN leg + nullifier, advance the
 * payment to SETTLED, and build an on-chain-only receipt. Double-claim is
 * rejected by the DB pre-check AND on-chain (the spent nullifier).
 */
async function settleWalletClaim(
  auth: ClaimAuth,
  note: Note,
  payment: ClaimablePayment,
  withdraw: Withdraw,
): Promise<ClaimResult> {
  await recordWithdraw(payment, note, withdraw, {
    status: "SETTLED",
    payoutMethod: "POOL_WALLET",
    receiverId: auth.receiverId,
  });

  const receipt = await buildPoolWalletReceipt(payment.id);
  logger.info({ paymentId: payment.id, txHash: withdraw.txHash }, "wallet claim settled");

  return {
    method: "wallet",
    txHash: withdraw.txHash,
    explorerUrl: withdraw.explorerUrl,
    paymentId: payment.id,
    receipt,
  };
}

/**
 * P5 (#87) — bank claim (the loop-closer), after the note was withdrawn into a
 * custody address (the ONCHAIN leg): drive the mock PDAX off-ramp, which sells XLM→PHP
 * and pays the bank via the existing signed fiat webhook (the FIAT leg). The two
 * legs reconcile by `intentId` (corridor + 1% FX) into a SETTLED payment + a
 * Stripe-style receipt with the fiat block + bank ref.
 *
 * Failure routing: the withdraw happens FIRST (funds land in custody). If the
 * off-ramp then fails, the webhook marks the FIAT leg + payment FAILED and this
 * throws 502 — the XLM sits in custody for a manual refund (real PDAX, #69, would
 * automate the reversal).
 */
async function settleBankClaim(
  auth: ClaimAuth,
  note: Note,
  payment: ClaimablePayment,
  withdraw: Withdraw,
  bank: ClaimBankPayout,
): Promise<ClaimResult> {
  // 1) Finalize the disbursement as a fiat (PHP) corridor + write the ONCHAIN
  //    leg. targetAmount is the quoted PHP the off-ramp must land within 1%.
  const targetPhp = quoteTargetAmount(payment.sourceAmount, payment.sourceAsset, OFFRAMP_CURRENCY);
  if (!targetPhp) {
    throw new AppError(422, "Unsupported corridor", `No ${payment.sourceAsset}->${OFFRAMP_CURRENCY} quote.`);
  }
  await recordWithdraw(payment, note, withdraw, {
    status: "ONCHAIN_CONFIRMED",
    payoutMethod: "POOL_BANK",
    receiverId: auth.receiverId,
    corridorTo: OFFRAMP_CURRENCY,
    targetCurrency: OFFRAMP_CURRENCY,
    targetAmount: targetPhp,
  });

  // 2) Mock PDAX off-ramp: sell XLM→PHP + pay the bank. Drives the REAL signed
  //    fiat webhook (same seam as real PDAX, #69) → writes the FIAT leg.
  await triggerMockPayout({
    intentId: payment.intentId,
    amount: targetPhp,
    currency: OFFRAMP_CURRENCY,
    recipientRef: `${bank.bankCode}/${bank.accountNumber}`,
    delayMs: 0, // synchronous so the claim can settle + receipt in one response
  });

  // 3) Reconcile ONCHAIN ↔ FIAT by intentId (idempotent — the webhook also
  //    enqueued a worker reconcile). Settles + builds the fiat receipt.
  const status = await tryReconcile(payment.id);
  if (status === "FAILED") {
    logger.warn({ paymentId: payment.id }, "bank claim off-ramp failed after withdraw (custody holds XLM)");
    throw new AppError(
      502,
      "Off-ramp failed",
      "The bank payout failed after withdrawal; the funds are held in custody for refund.",
    );
  }

  const receiptRow = await prisma.receipt.findUnique({ where: { paymentId: payment.id } });
  logger.info({ paymentId: payment.id, txHash: withdraw.txHash, status }, "bank claim processed");

  return {
    method: "bank",
    txHash: withdraw.txHash,
    explorerUrl: withdraw.explorerUrl,
    paymentId: payment.id,
    receipt: (receiptRow?.json as Receipt | undefined) ?? undefined,
  };
}
