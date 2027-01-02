import "server-only";
import { prisma } from "../db";
import { Prisma, type PaymentSettlement } from "../generated/prisma/client";
import { impliedRate } from "../settlement/path-payment";
import { slippageOf } from "../settlement/slippage";
import type { SettlementReceipt } from "../ui/types";

const D = Prisma.Decimal;

// Recompute-side constants (never client-supplied):
// Soroban inclusion fee for the private-payment invocation (Protocol 26 testnet).
const NETWORK_FEE_XLM = "0.00041";
// Shown unless the workspace has set AnchorConfig.config.anchorFeeFlat: the demo
// payout takes no fee, so no figure may suggest one (#324). Reports read it as 0.
const NO_ANCHOR_FEE = "Not charged (demo)";

/**
 * Treasury Float Yield (#161 P4) — the yield block. Present only when the payment
 * had a `YieldPosition` (idle balance swept into YLDS between funding and
 * disbursement). Every figure is derived from the stored position so the receipt
 * never re-derives / drifts. Readers (PDF, ReceiptPanel, reconciliation) treat it
 * as optional and hide it when absent.
 */
export type YieldReceipt = {
  asset: string;
  status: string; // SWEPT_OUT (unwound) | FAILED (served from buffer)
  principal: string; // source-asset amount swept into yield
  accrued: string; // gross yield earned over the hold
  platformFee: string; // feeBps applied to the accrued yield
  netYield: string; // accrued − platformFee (to the tenant)
  feeBps: string;
  slippage: string; // round-trip swap slippage cost
  sweepInTx: string;
  sweepOutTx: string;
};

export type Receipt = {
  id: string;
  paymentId: string;
  status: "settled";
  created: string;
  corridor: { from: string; to: string };
  amounts: {
    source: { currency: string; value: string };
    destination: { currency: string; value: string };
  };
  fx: { rate: string; asOf: string };
  fees: { network: string; anchor: string; platform: string };
  slippage: string;
  onchain: { txHash: string; ledger: number; proofHash: string; asset: string };
  fiat: { provider: string; reference: string; bankRef: string };
  privacy: { shielded: boolean; viewKeyDisclosed: boolean };
  settlement?: SettlementReceipt;
  yield?: YieldReceipt;
};

type YieldPositionRow = {
  status: string;
  yieldAsset: string;
  principal: Prisma.Decimal;
  sweptInAmount: Prisma.Decimal | null;
  sweptOutAmount: Prisma.Decimal | null;
  accruedYield: Prisma.Decimal;
  feeBps: Prisma.Decimal;
  sweepInTxHash: string | null;
  sweepOutTxHash: string | null;
};

/** Derive the receipt yield block from a stored position (no re-derivation drift). */
export function buildYieldBlock(pos: YieldPositionRow): YieldReceipt {
  const principal = new D(pos.principal.toString());
  const accrued = new D(pos.accruedYield.toString());
  const platformFee = accrued.mul(new D(pos.feeBps.toString())).div(10000);
  const netYield = accrued.minus(platformFee);

  // Round-trip swap slippage: (principal − YLDS acquired) + (gross − USDC returned).
  const inSlip = pos.sweptInAmount ? principal.minus(new D(pos.sweptInAmount.toString())) : new D(0);
  const grossReturn = principal.plus(accrued);
  const outSlip = pos.sweptOutAmount
    ? grossReturn.minus(new D(pos.sweptOutAmount.toString()))
    : new D(0);
  const slippage = inSlip.plus(outSlip);

  return {
    asset: pos.yieldAsset,
    status: pos.status,
    principal: principal.toFixed(2),
    accrued: accrued.toFixed(8),
    platformFee: platformFee.toFixed(8),
    netYield: netYield.toFixed(8),
    feeBps: pos.feeBps.toString(),
    slippage: slippage.toFixed(8),
    sweepInTx: pos.sweepInTxHash ?? "",
    sweepOutTx: pos.sweepOutTxHash ?? "",
  };
}

/** "native" → "XLM", "USDC:G…" → "USDC". */
const assetCode = (asset: string): string => (asset === "native" ? "XLM" : asset.split(":")[0]!);

/** The receipt's settlement block (#324), or undefined unless the transfer is confirmed. */
export function buildSettlementBlock(s: PaymentSettlement | null | undefined): SettlementReceipt | undefined {
  if (s?.status !== "CONFIRMED" || !s.amountReceived || !s.txHash || !s.ledger) return undefined;
  const amountSent = s.amountSent.toFixed(7);
  const amountExpected = s.amountExpected.toFixed(7);
  const amountReceived = s.amountReceived.toFixed(7);
  return {
    txHash: s.txHash,
    ledger: s.ledger,
    explorerUrl: `https://stellar.expert/explorer/testnet/tx/${s.txHash}`,
    sendAsset: assetCode(s.sendAsset),
    receiveAsset: assetCode(s.receiveAsset),
    amountSent,
    amountExpected,
    minReceived: s.minReceived.toFixed(7),
    amountReceived,
    rate: impliedRate(amountSent, amountReceived),
    slippage: slippageOf(amountExpected, amountReceived),
  };
}

export async function buildReceipt(paymentId: string): Promise<Receipt> {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: { legs: true, receipt: true, yieldPosition: true, settlement: true },
  });
  if (!payment) throw new Error(`buildReceipt: payment ${paymentId} not found`);

  const onchain = payment.legs.find((l) => l.legType === "ONCHAIN");
  const fiat = payment.legs.find((l) => l.legType === "FIAT");
  if (!onchain || !fiat) throw new Error("buildReceipt: both legs required");

  // Recompute from stored on-chain + anchor data — never trust a client amount.
  const source = new D(payment.sourceAmount.toString());
  const destination = new D((fiat.amount ?? payment.targetAmount ?? 0).toString());
  const quoted = payment.targetAmount ? new D(payment.targetAmount.toString()) : destination;

  const rate = source.gt(0) ? destination.div(source) : new D(0);
  const slippage = quoted.gt(0) ? quoted.minus(destination).div(quoted).abs() : new D(0);

  const anchorCfg = await prisma.anchorConfig.findFirst({ where: { tenantId: payment.tenantId } });
  const cfg = (anchorCfg?.config ?? null) as { anchorFeeFlat?: string } | null;
  const anchorFee =
    typeof cfg?.anchorFeeFlat === "string"
      ? `${payment.corridorTo} ${new D(cfg.anchorFeeFlat).toFixed(2)}`
      : NO_ANCHOR_FEE;

  const json: Receipt = {
    id: `rcpt_${payment.id}`,
    paymentId: payment.id,
    status: "settled",
    created: new Date().toISOString(),
    corridor: { from: payment.corridorFrom, to: payment.corridorTo },
    amounts: {
      // The payment's asset; the corridor keeps its own currency name (#324). It moved
      // on Stellar only if there is a settlement block.
      source: { currency: payment.sourceAsset, value: source.toFixed(2) },
      destination: { currency: payment.corridorTo, value: destination.toFixed(2) },
    },
    fx: { rate: rate.toFixed(2), asOf: (fiat.receivedAt ?? new Date()).toISOString() },
    fees: {
      network: `${NETWORK_FEE_XLM} XLM`,
      anchor: anchorFee,
      platform: "0.00",
    },
    slippage: slippage.toFixed(4),
    onchain: {
      txHash: onchain.txHash ?? "",
      ledger: onchain.ledger ?? 0,
      proofHash: payment.proofHash ?? "",
      asset: payment.sourceAsset,
    },
    fiat: {
      provider: fiat.provider ?? "mock-anchor",
      reference: fiat.providerRef ?? "",
      bankRef: fiat.bankRef ?? "",
    },
    privacy: { shielded: payment.shielded, viewKeyDisclosed: false },
  };

  const settlement = buildSettlementBlock(payment.settlement);
  if (settlement) json.settlement = settlement;

  // Treasury Float Yield (#161 P4): surface the yield hops when the payment's
  // idle balance was swept — never hide the two swap legs from the receipt.
  if (payment.yieldPosition) {
    json.yield = buildYieldBlock(payment.yieldPosition);
  }

  await prisma.receipt.upsert({
    where: { paymentId: payment.id },
    create: { paymentId: payment.id, json: json as unknown as Prisma.InputJsonValue },
    update: { json: json as unknown as Prisma.InputJsonValue },
  });

  return json;
}

/**
 * On-chain-only receipt for a pool **wallet** claim (P4, #86). The pool withdraw
 * IS settlement (Rail A — no two-leg fiat match), so there is no `fiat` block and
 * no FX/anchor fee. Distinguished from the fiat receipt by `rail: "pool-wallet"`.
 * Renders through the same PDF path (lib/pdf/receipt.ts reads fields defensively).
 */
export type PoolReceipt = {
  id: string;
  paymentId: string;
  status: "settled";
  rail: "pool-wallet";
  created: string;
  corridor: { from: string; to: string };
  amounts: {
    source: { currency: string; value: string };
    destination: { currency: string; value: string };
  };
  onchain: { txHash: string; ledger: number; nullifierHash: string; asset: string };
  /**
   * Which privacy pool moved the money (#268): our own ShieldedPool or Stellar
   * Private Payments. On SPP the funding deposit tx is included alongside the
   * payout tx so an auditor can follow both legs on the explorer.
   */
  pool: {
    kind: "trexure" | "spp";
    contractId: string;
    depositTxHash?: string;
    commitment?: string;
    /** SPP only (#269): "transfer" = private note for a registered recipient; "withdraw" = public XLM. */
    payoutMode?: "transfer" | "withdraw";
  };
  privacy: { shielded: boolean; viewKeyDisclosed: boolean };
};

export async function buildPoolWalletReceipt(paymentId: string): Promise<PoolReceipt> {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: { legs: true },
  });
  if (!payment) throw new Error(`buildPoolWalletReceipt: payment ${paymentId} not found`);

  const onchain = payment.legs.find((l) => l.legType === "ONCHAIN");
  if (!onchain) throw new Error("buildPoolWalletReceipt: on-chain leg required");

  // XLM in, XLM out — the withdrawn amount equals the source (no FX). 7-dp XLM.
  const value = new D(payment.sourceAmount.toString()).toFixed(7);

  const json: PoolReceipt = {
    id: `rcpt_${payment.id}`,
    paymentId: payment.id,
    status: "settled",
    rail: "pool-wallet",
    created: new Date().toISOString(),
    corridor: { from: payment.corridorFrom, to: payment.corridorTo },
    amounts: {
      source: { currency: payment.corridorFrom, value },
      destination: { currency: payment.corridorTo, value },
    },
    onchain: {
      txHash: onchain.txHash ?? "",
      ledger: onchain.ledger ?? 0,
      nullifierHash: payment.poolNullifierHash ?? "",
      asset: payment.sourceAsset,
    },
    pool:
      payment.rail === "SPP"
        ? {
            kind: "spp",
            contractId: onchain.contractId ?? "",
            depositTxHash: payment.sppDepositTxHash ?? undefined,
            commitment: payment.sppCommitment ?? undefined,
            payoutMode: payment.sppPayoutMode === "transfer" || payment.sppPayoutMode === "withdraw" ? payment.sppPayoutMode : undefined,
          }
        : { kind: "trexure", contractId: onchain.contractId ?? "" },
    privacy: { shielded: payment.shielded, viewKeyDisclosed: false },
  };

  await prisma.receipt.upsert({
    where: { paymentId: payment.id },
    create: { paymentId: payment.id, json: json as unknown as Prisma.InputJsonValue },
    update: { json: json as unknown as Prisma.InputJsonValue },
  });

  return json;
}
