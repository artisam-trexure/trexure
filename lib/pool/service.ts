import "server-only";

import { Keypair } from "@stellar/stellar-sdk";

import { Prisma } from "@/lib/generated/prisma/client";
import { env } from "@/lib/env";
import { AppError } from "@/lib/http/problem";
import type { PoolDepositInput, PoolWithdrawInput } from "@/lib/validation/pool";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/log";
import { sppDeposit, sppWithdraw, sppTransfer, sppIsRegistered } from "@/lib/spp/rail";
import { ensureTenantIdentity, identityForPayment } from "@/lib/spp/identity";
import { operatorIdentity } from "@/lib/spp/cli";
import { SppOutcomeUnknownError } from "@/lib/spp/cli";
import { submitDeposit } from "./deposit";
import { submitWithdraw } from "./withdraw";
import { generateNote, parseNote, serializeNote, type Note } from "./note";
import { poolContractId, poolCapacity, syncPoolTree } from "./sync";

/**
 * The server/relayer account that custodies pool withdrawals for the bank claim
 * path (P5, #87) — the same account that signs pool txs. Derived lazily so a
 * placeholder secret in a mocked test never forces a strkey decode.
 */
export function custodyAddress(): string {
  return Keypair.fromSecret(env.STELLAR_SOURCE_SECRET).publicKey();
}

/**
 * Service layer for the shielded-pool rail (P6, #65). Thin glue over the P4 lib
 * (deposit/withdraw) + P5 sync; server-signed for the demo. Routes stay thin and
 * delegate here (mirrors lib/payments/service.ts).
 */

const STROOP = 10_000_000n;
export const explorerUrl = (txHash: string) => `https://stellar.expert/explorer/testnet/tx/${txHash}`;

/**
 * Convert a decimal-string XLM amount to whole stroops WITHOUT touching a JS
 * float (#143 H2). `amount * 1e7` in `number` silently loses precision above
 * ~9e8 XLM (2^53 stroops); Prisma.Decimal is exact. Throws on a non-finite,
 * non-positive, or sub-stroop-precision (> 7 dp) amount rather than rounding
 * money away.
 */
export function xlmToStroops(amount: string): bigint {
  const d = new Prisma.Decimal(amount);
  if (!d.isFinite() || d.lte(0)) throw new Error(`invalid XLM amount: ${amount}`);
  const stroops = d.mul(STROOP.toString());
  if (!stroops.isInteger()) throw new Error(`XLM amount exceeds stroop precision (7 dp): ${amount}`);
  return BigInt(stroops.toFixed(0));
}

export type PoolDepositResult = {
  note: string;
  commitment: string;
  amount: string;
  txHash: string;
  ledger: number;
  explorerUrl: string;
};

/**
 * Fail fast when the shielded pool can't fit `needed` more deposits, BEFORE any
 * SAC transfer is attempted, so callers get an actionable 409 instead of a raw
 * `TreeFull` HostError from the deposit simulation. The pool tree is fixed-size
 * (2^depth leaves, cumulative and non-resettable — see `POOL_TREE_CAPACITY`);
 * once full it must be reset/redeployed. Batches size the whole run up-front so a
 * partial fill can't leave some rows cryptically failing mid-batch.
 */
export async function assertPoolCapacity(needed: number, rail: PayoutRail = activeRail()): Promise<void> {
  // The SPP pool is a shared 2^20+ tree; capacity is only our problem on our own pool.
  if (rail === "SPP") return;
  const { used, capacity, remaining } = await poolCapacity();
  if (remaining < needed) {
    throw new AppError(
      409,
      "Shielded pool full",
      needed <= 1
        ? `The shielded pool is full (${used} of ${capacity} leaves used). No new shielded deposits can be made until it is reset or redeployed.`
        : `The shielded pool has only ${remaining} free ${remaining === 1 ? "slot" : "slots"} of ${capacity}, but this batch needs ${needed}. Reset/redeploy the pool or send a smaller batch.`,
    );
  }
}

/** Shield `amount` XLM into the pool; returns the one-time claim note + tx. */
export async function createPoolDeposit(
  input: PoolDepositInput,
  opts?: { skipCapacityCheck?: boolean },
): Promise<PoolDepositResult> {
  const amountStroops = xlmToStroops(input.amount);
  // Guard the single-deposit path. Batches pre-check the whole run once and pass
  // skipCapacityCheck to avoid an RPC event scan (and a lag-induced race) per row.
  if (!opts?.skipCapacityCheck) await assertPoolCapacity(1, "TREXURE_POOL");
  const res = await submitDeposit({ amount: amountStroops, poolContractId: poolContractId() });
  return {
    note: res.noteString,
    commitment: "0x" + res.commitment.toString("hex"),
    amount: input.amount,
    txHash: res.txHash,
    ledger: res.ledger,
    explorerUrl: explorerUrl(res.txHash),
  };
}

export type PoolWithdrawResult = { txHash: string; ledger: number; explorerUrl: string };

/** Claim a note: prove membership + pay `recipient` from the pool. */
export async function createPoolWithdraw(input: PoolWithdrawInput): Promise<PoolWithdrawResult> {
  let note;
  try {
    note = parseNote(input.note);
  } catch {
    throw new AppError(422, "Invalid note", "The note is malformed or not a trexure pool note");
  }

  const { tree, leaves } = await syncPoolTree();
  const leafIndex = leaves.findIndex((c) => c === note.commitment);
  if (leafIndex < 0) {
    throw new AppError(422, "Unknown note", "This note's deposit is not in the pool (already claimed or wrong pool)");
  }

  const res = await submitWithdraw({
    note,
    recipientPublicKey: input.recipient,
    tree,
    leafIndex,
    poolContractId: poolContractId(),
  });
  return { txHash: res.txHash, ledger: res.ledger, explorerUrl: explorerUrl(res.txHash) };
}

// ---------------------------------------------------------------------------
// Rail-aware payout spine (#268, epic #266). Used by the PRODUCT paths — batch
// disbursement, payroll, receiver claims — which always have a Payment row to
// record which pool moved the money. The standalone /pool demo surfaces above
// stay on our own pool on purpose: they have no Payment, and on SPP the
// database IS the nullifier set (see createRailWithdraw).
// ---------------------------------------------------------------------------

export type PayoutRail = "TREXURE_POOL" | "SPP";

/** The rail NEW product payouts go on (existing rows keep the rail they were funded on). */
export function activeRail(): PayoutRail {
  return env.ENABLE_SPP_RAIL ? "SPP" : "TREXURE_POOL";
}

const hex32 = (x: bigint): string => "0x" + x.toString(16).padStart(64, "0");

/** Whole stroops → decimal XLM string (exact). */
export function stroopsToXlm(stroops: bigint): string {
  return new Prisma.Decimal(stroops.toString()).div(STROOP.toString()).toFixed();
}

export type RailDepositResult = PoolDepositResult & {
  rail: PayoutRail;
  /** SPP only: the SPP note commitment created by the deposit. */
  sppCommitment?: string;
  /** SPP only (#278): the tenant identity that owns the note; undefined = platform operator. */
  sppIdentityId?: string;
};

/**
 * Put `amount` XLM into whichever pool the deployment runs on. On SPP the
 * value goes into the OPERATOR's pool balance and the returned `note` is a
 * freshly minted Trexure note used purely as the claim credential (bearer-
 * safe, never persisted, same claim flow) — its commitment is what the
 * Payment row is keyed on, exactly as on our own pool.
 */
export async function createRailDeposit(
  input: PoolDepositInput,
  opts?: { skipCapacityCheck?: boolean; /** #278: fund from this tenant's own SPP identity when per-tenant identities are on. */ tenantId?: string },
): Promise<RailDepositResult> {
  if (!env.ENABLE_SPP_RAIL) return { rail: "TREXURE_POOL", ...(await createPoolDeposit(input, opts)) };

  const amountStroops = xlmToStroops(input.amount);
  const identity = env.SPP_PER_TENANT_IDENTITIES && opts?.tenantId ? await ensureTenantIdentity(opts.tenantId) : null;
  const res = await sppDeposit(input.amount, identity ?? operatorIdentity());
  const claimNote: Note = generateNote(amountStroops);
  return {
    rail: "SPP",
    note: serializeNote(claimNote),
    commitment: hex32(claimNote.commitment),
    sppCommitment: res.commitment ?? undefined,
    sppIdentityId: identity?.id,
    amount: input.amount,
    txHash: res.txHash,
    ledger: res.ledger,
    explorerUrl: res.explorerUrl,
  };
}

/**
 * Pay a claimable Payment out to `recipient`. Dispatches on the PAYMENT's rail
 * (not the flag) so a deployment that switches rails keeps paying old rows
 * from the pool that holds their money.
 *
 * On SPP there is no on-chain nullifier tied to the Trexure note, so the
 * Payment row is the nullifier set: the claim is marked atomically
 * (`poolNullifierHash` null → set) BEFORE the withdraw, and rolled back if the
 * withdraw throws. A concurrent second claim sees count 0 and gets 409.
 */
export type SppPayoutMode = "transfer" | "withdraw";

/**
 * Which SPP payout to use for `recipient` (#269): a private `transfer` when the
 * address is registered in SPP's public-key registry, else a public
 * `withdraw`. `forcePublic` (the bank/custody path) always withdraws — custody
 * needs public XLM to off-ramp, and the operator IS registered, so a transfer
 * would just hand the note back to ourselves. A registry lookup failure falls
 * back to withdraw (money still arrives; privacy is best-effort, logged).
 */
export async function chooseSppPayoutMode(recipient: string, forcePublic = false): Promise<SppPayoutMode> {
  if (forcePublic) return "withdraw";
  try {
    return (await sppIsRegistered(recipient)) ? "transfer" : "withdraw";
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "spp.registry_lookup_failed");
    return "withdraw";
  }
}

export async function createRailWithdraw(input: {
  payment: { id: string; rail: PayoutRail; tenantId: string; sppIdentityId?: string | null };
  note: string;
  recipient: string;
  /** Bank/custody path: the recipient must receive PUBLIC XLM (#269). */
  forcePublic?: boolean;
  /** Ceiling for the SPP CLI call; used by the reconciliation E2E to force an outcome-unknown lock (#279). */
  sppTimeoutMs?: number;
  /** The claiming receiver, persisted at lock time so a reconciled settle matches the happy path (#279). */
  receiverId?: string | null;
}): Promise<PoolWithdrawResult & { mode?: SppPayoutMode }> {
  if (input.payment.rail !== "SPP") return createPoolWithdraw({ note: input.note, recipient: input.recipient });
  if (!env.ENABLE_SPP_RAIL) {
    throw new AppError(409, "SPP rail disabled", "This disbursement was funded through Stellar Private Payments, but the SPP rail is turned off on this deployment.");
  }

  let note: Note;
  try {
    note = parseNote(input.note);
  } catch {
    throw new AppError(422, "Invalid note", "The note is malformed or not a trexure pool note");
  }
  const nullifierHash = hex32(note.nullifierHash);
  const mode = await chooseSppPayoutMode(input.recipient, input.forcePublic);

  const marked = await prisma.payment.updateMany({
    where: { id: input.payment.id, poolNullifierHash: null, status: { not: "SETTLED" } },
    data: { poolNullifierHash: nullifierHash, sppPayoutMode: mode, ...(input.receiverId ? { receiverId: input.receiverId } : {}) },
  });
  if (marked.count !== 1) throw new AppError(409, "Already claimed", "This note has already been claimed.");

  try {
    // #278: pay from the identity that holds this payout's note (the platform operator for older rows).
    const identity = await identityForPayment({ sppIdentityId: input.payment.sppIdentityId ?? null, tenantId: input.payment.tenantId });
    const args = { amountXlm: stroopsToXlm(note.amount), recipient: input.recipient, timeoutMs: input.sppTimeoutMs, identity };
    const res = mode === "transfer" ? await sppTransfer(args) : await sppWithdraw(args);
    return { ...res, mode };
  } catch (err) {
    if (err instanceof SppOutcomeUnknownError) {
      // The CLI may have paid (timeout mid-confirmation, or a failure after it
      // logged a submitted tx). The claim STAYS marked — re-opening it would
      // allow a double payout. Flag the row so the reconcile worker / an
      // operator can settle or release it from chain state (#279).
      await prisma.payment.updateMany({
        where: { id: input.payment.id, poolNullifierHash: nullifierHash },
        data: { sppPayoutState: "PENDING_RECONCILIATION", sppPayoutTxHash: err.txHash, sppPayoutLockedAt: new Date() },
      });
      logger.error({ paymentId: input.payment.id, txHash: err.txHash, detail: err.detail }, "spp.withdraw.outcome_unknown");
      throw new AppError(
        502,
        "Payout outcome unknown",
        "The payout may or may not have completed on-chain. It has been locked pending reconciliation; do not retry.",
      );
    }
    // A clean pre-submission failure: money did not move; give the claim back.
    await prisma.payment.updateMany({ where: { id: input.payment.id, poolNullifierHash: nullifierHash }, data: { poolNullifierHash: null, sppPayoutMode: null } });
    logger.warn({ paymentId: input.payment.id }, "spp.withdraw.rolled_back");
    throw err;
  }
}
