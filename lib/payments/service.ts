import "server-only";

import { randomBytes } from "node:crypto";
import { forTenant } from "../db";
import { shield } from "../zk";
import { buildShieldPayload } from "./shield-payload";
import { buildAndSubmitPrivatePayment } from "../stellar/client";
import { TransactionOutcomeUnknownError } from "../stellar/submit";
import { QUEUE, watchOnchainQueue, reconcileQueue } from "../queue";
import { corridorFor, type CreatePaymentInput, type ListPaymentsQuery } from "../validation/payments";
import { AppError } from "../http/problem";
import { quoteTargetAmount } from "../fx";
import { env } from "../env";
import { logger } from "../log";
import { sweepIn } from "../yield/sweep";
import { settleInUsdc, settlesInUsdc, type SettlementRecord } from "../settlement/settle";
import type { Payment, Prisma } from "../generated/prisma/client";

export type PaymentListItem = {
  id: string;
  status: string;
  sourceAmount: string;
  targetCurrency: string;
  corridorFrom: string;
  corridorTo: string;
  createdAt: string;
};

export type PaymentDetail = {
  id: string;
  intentId: string;
  status: string;
  sourceAsset: string;
  sourceAmount: string;
  targetCurrency: string;
  targetAmount: string | null;
  corridorFrom: string;
  corridorTo: string;
  recipientRef: string;
  shielded: boolean;
  proofHash: string | null;
  createdAt: string;
  updatedAt: string;
  legs: Array<{
    id: string;
    legType: string;
    status: string;
    txHash: string | null;
    ledger: number | null;
    contractId: string | null;
    provider: string | null;
    providerRef: string | null;
    bankRef: string | null;
    amount: string | null;
    currency: string | null;
  }>;
  receipt: { id: string; json: unknown; generatedAt: string } | null;
};

const newIntentId = (): string => `intent_${randomBytes(16).toString("hex")}`;

/**
 * Create a private payment: shield the payload (stub in Phase 3), submit the Soroban tx
 * (intentId rides as a contract-call argument), persist Payment(PENDING) + ONCHAIN leg,
 * enqueue watch-onchain.
 * Amounts are stored as Prisma Decimal — the validated decimal string is passed straight through.
 */
export async function createPayment(
  tenantId: string,
  input: CreatePaymentInput,
): Promise<{ id: string; intentId: string; status: string }> {
  const db = forTenant(tenantId);
  const intentId = newIntentId();
  const { from, to } = corridorFor(input.sourceAsset, input.targetCurrency);

  // The tenant name is the "sender" in the shielded payload (matches the seed +
  // signup fixtures). Tenant is not a tenant-scoped model, so this reads plainly.
  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { name: true } });
  const tenantName = tenant?.name ?? "";

  // 1. Shield the true payload in the canonical display shape the Internal
  //    Enclave reads (sender/recipient/asset/amount). See buildShieldPayload.
  const shielded = await shield(buildShieldPayload(input, { tenantName, intentId }), tenantId);

  type Recorded = { txHash: string | null; ledger: number | null; contractId: string };
  const notRecorded: Recorded = { txHash: null, ledger: null, contractId: env.ZK_CONTRACT_ID };
  // Persist Payment + ONCHAIN leg (+ settlement). tenantId is injected by the forTenant() extension
  // at runtime, and the AES-derived Bytes are Node Buffers — both reasons the data is
  // asserted to the Prisma input type (see Phase 0/2 notes on Bytes + tenant scoping).
  const save = (onchain: Recorded, settlement?: SettlementRecord) =>
    db.payment.create({
      data: {
        intentId,
        status: "PENDING",
        sourceAsset: input.sourceAsset,
        sourceAmount: input.amount, // Prisma coerces the decimal string to Decimal(38,8).
        targetCurrency: input.targetCurrency,
        targetAmount: quoteTargetAmount(input.amount, from, to),
        corridorFrom: from,
        corridorTo: to,
        recipientRef: input.recipientRef,
        shielded: true,
        encryptedPayload: shielded.encryptedPayload,
        payloadNonce: shielded.payloadNonce,
        proofHash: shielded.proofHash,
        legs: { create: { legType: "ONCHAIN", status: "PENDING", ...onchain } },
        ...(settlement ? { settlement: { create: settlement } } : {}),
      } as unknown as Prisma.PaymentUncheckedCreateInput,
    });
  // Submit the Soroban tx. The intentId — the reconciliation join key — is the
  // first contract-call argument; the watch-onchain worker matches on contract
  // events, never on a tx memo. The proofHash rides along as the recorded
  // commitment so the event watch-onchain consumes carries the real value.
  const record = (): Promise<Recorded> =>
    buildAndSubmitPrivatePayment({
      intentId,
      amount: input.amount,
      sourceAsset: input.sourceAsset,
      commitment: shielded.proofHash,
    }).catch((err: unknown) => {
      // It may have been applied, so it must not be lost: keep the payment, without
      // a ledger, and let watch-onchain confirm it or mark it FAILED. Failing here
      // would release the Idempotency-Key, and a retry would pay a second time.
      if (!(err instanceof TransactionOutcomeUnknownError)) throw err;
      logger.warn({ intentId, txHash: err.txHash }, "payment sent but not confirmed; left to the watcher");
      return { ...notRecorded, txHash: err.txHash };
    });

  // 2. Move the value if this payment does (#321), then record the commitment.
  let payment: Payment;
  let settlement: SettlementRecord | null = null;
  if (settlesInUsdc(input.sourceAsset)) {
    // Saved as PENDING after the swap is signed and before it is sent (#322), so a
    // crash at any later point leaves a payment the worker can finish.
    const saved: Payment[] = [];
    settlement = await settleInUsdc(input.amount, async (pending) => {
      saved.push(await save(notRecorded, pending));
    }).catch(async (err: unknown) => {
      // Refused, so nothing moved: leave nothing behind. If this fails, the worker
      // finds that the swap was not applied and marks the payment FAILED.
      for (const { id } of saved) {
        await db.payment.delete({ where: { id } }).catch((cleanupErr: unknown) => {
          logger.error({ paymentId: id, err: cleanupErr }, "could not remove the payment of a refused swap");
        });
      }
      throw err;
    });
    payment = saved[0]!;
    // Money has moved, or may have: from here on nothing throws, and whatever does
    // not work out is left to the worker. An unclear swap is not recorded yet.
    if (settlement.status === "CONFIRMED") {
      try {
        const { status, amountSent, amountReceived, ledger } = settlement;
        await db.paymentSettlement.update({
          where: { paymentId: payment.id },
          data: { status, amountSent, amountReceived, ledger },
        });
        await db.paymentLeg.update({
          where: { paymentId_legType: { paymentId: payment.id, legType: "ONCHAIN" } },
          data: await record(),
        });
      } catch (err) {
        logger.error(
          { paymentId: payment.id, intentId, settlementTxHash: settlement.txHash, err },
          "USDC settled but the payment is not finished; left to the watcher",
        );
      }
    }
  } else {
    payment = await save(await record());
  }

  // 3. Enqueue watch-onchain for the worker (Phase 5 consumes it).
  await watchOnchainQueue.add(QUEUE.WATCH_ONCHAIN, { paymentId: payment.id }).catch((err: unknown) => {
    if (!settlement) throw err;
    // The payment is saved, and the worker's settlement pass picks it up.
    logger.error({ paymentId: payment.id, err }, "could not queue the payment for the watcher");
  });

  // 4. Treasury Float Yield (#161 P2): sweep the eligible idle balance into the
  //    yield asset. Flag-gated (default off → pure no-op) and best-effort — a
  //    sweep failure must NEVER fail the payment; the funds simply stay liquid.
  let status = payment.status;
  if (env.ENABLE_YIELD && settlement?.status !== "PENDING") {
    try {
      const sweep = await sweepIn(tenantId, payment.id);
      if (sweep.swept) status = "SWEPT_IN";
    } catch (err) {
      logger.error({ paymentId: payment.id, err }, "yield sweep-in failed; payment stays liquid");
    }
  }

  logger.info({ paymentId: payment.id, intentId, status }, "payment created");
  return { id: payment.id, intentId, status };
}

/** Tenant-scoped, cursor-paginated payment list with optional status/corridor filters. */
export async function listPayments(
  tenantId: string,
  q: ListPaymentsQuery,
): Promise<{ items: PaymentListItem[]; nextCursor: string | null }> {
  const db = forTenant(tenantId);
  const where: Prisma.PaymentWhereInput = {};
  if (q.status) where.status = q.status;
  if (q.corridor) {
    const [from, to] = q.corridor.split("->");
    if (from) where.corridorFrom = from;
    if (to) where.corridorTo = to;
  }

  const rows = await db.payment.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: q.limit + 1, // fetch one extra to compute nextCursor
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });

  const hasMore = rows.length > q.limit;
  const page = hasMore ? rows.slice(0, q.limit) : rows;

  return {
    items: page.map((p) => ({
      id: p.id,
      status: p.status,
      sourceAmount: p.sourceAmount.toString(),
      targetCurrency: p.targetCurrency,
      corridorFrom: p.corridorFrom,
      corridorTo: p.corridorTo,
      createdAt: p.createdAt.toISOString(),
    })),
    nextCursor: hasMore ? page[page.length - 1]!.id : null,
  };
}

/** Full payment + legs + receipt, tenant-scoped. Throws AppError(404) if missing/cross-tenant. */
export async function getPaymentById(tenantId: string, id: string): Promise<PaymentDetail> {
  const db = forTenant(tenantId);
  const p = await db.payment.findFirst({
    where: { id },
    include: { legs: true, receipt: true },
  });
  if (!p) throw new AppError(404, "Payment not found", `No payment ${id} for this tenant`);

  return {
    id: p.id,
    intentId: p.intentId,
    status: p.status,
    sourceAsset: p.sourceAsset,
    sourceAmount: p.sourceAmount.toString(),
    targetCurrency: p.targetCurrency,
    targetAmount: p.targetAmount ? p.targetAmount.toString() : null,
    corridorFrom: p.corridorFrom,
    corridorTo: p.corridorTo,
    recipientRef: p.recipientRef,
    shielded: p.shielded,
    proofHash: p.proofHash,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    legs: p.legs.map((l) => ({
      id: l.id,
      legType: l.legType,
      status: l.status,
      txHash: l.txHash,
      ledger: l.ledger,
      contractId: l.contractId,
      provider: l.provider,
      providerRef: l.providerRef,
      bankRef: l.bankRef,
      amount: l.amount ? l.amount.toString() : null,
      currency: l.currency,
    })),
    receipt: p.receipt
      ? { id: p.receipt.id, json: p.receipt.json, generatedAt: p.receipt.generatedAt.toISOString() }
      : null,
  };
}

/** Re-enqueue reconcile for a payment the caller's tenant owns. Throws 404 otherwise. */
export async function enqueueReconcile(tenantId: string, paymentId: string): Promise<void> {
  const db = forTenant(tenantId);
  const exists = await db.payment.findFirst({ where: { id: paymentId }, select: { id: true } });
  if (!exists) throw new AppError(404, "Payment not found", `No payment ${paymentId} for this tenant`);
  await reconcileQueue.add(QUEUE.RECONCILE, { paymentId });
  logger.info({ paymentId }, "reconcile re-enqueued");
}
