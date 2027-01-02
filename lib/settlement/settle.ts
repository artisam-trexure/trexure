import "server-only";

/**
 * Settle a USDC payment (#321): the operator swaps XLM through Stellar's
 * built-in exchange and the USDC arrives in SETTLEMENT_ACCOUNT.
 *
 * Order: can the account receive it → what does it cost → what is the least we
 * accept → sign → `save` → send. `save` stores the settlement as PENDING with its
 * hash, so not even a crash right after sending can lose it; if it throws,
 * nothing is sent. Throws only when nothing moved. Once the transfer is sent it
 * always returns a record: CONFIRMED, or PENDING when the network gave no clear
 * answer, which the worker looks up (#322).
 */
import { env } from "../env";
import { logger } from "../log";
import { assetToString } from "./assets";
import { quoteStrictReceive, settlementUsdc } from "./path-payment";
import { PathPaymentOutcomeUnknownError, sendPathPaymentStrictSend } from "./path-payment-send";
import { minReceived } from "./slippage";
import { assertCanReceive } from "./trustline";

/** A settlement in the shape `PaymentSettlement` stores. The nulls are for PENDING. */
export type SettlementRecord = {
  status: "CONFIRMED" | "PENDING";
  sendAsset: string;
  receiveAsset: string;
  amountSent: string;
  amountExpected: string;
  minReceived: string;
  amountReceived: string | null;
  maxSlippageBps: number;
  path: string[];
  txHash: string;
  ledger: number | null;
};

/** Whether creating this payment moves real USDC. */
export const settlesInUsdc = (sourceAsset: string): boolean =>
  env.ENABLE_USDC_SETTLEMENT && sourceAsset === "USDC";

type SaveSettlement = (pending: SettlementRecord) => Promise<void>;

export async function settleInUsdc(amount: string, save: SaveSettlement): Promise<SettlementRecord> {
  try {
    return await swap(amount, save);
  } catch (err) {
    const { name, txHash } = err as { name?: string; txHash?: string };
    logger.warn({ outcome: "refused", reason: name, txHash, err }, "USDC settlement refused; nothing was sent");
    throw err;
  }
}

async function swap(amount: string, save: SaveSettlement): Promise<SettlementRecord> {
  const destination = env.SETTLEMENT_ACCOUNT;
  // lib/env.ts requires it when the flag is on; this narrows the type.
  if (!destination) throw new Error("SETTLEMENT_ACCOUNT is not set");

  const usdc = await settlementUsdc();
  await assertCanReceive(destination, usdc, amount);
  const quote = await quoteStrictReceive({ sendAsset: "native", destAsset: usdc, destAmount: amount });
  const maxSlippageBps = env.SETTLEMENT_MAX_SLIPPAGE_BPS;
  const destMin = minReceived(amount, maxSlippageBps);

  const terms = {
    sendAsset: assetToString(quote.sendAsset),
    receiveAsset: assetToString(usdc),
    amountSent: quote.sendAmount,
    amountExpected: quote.destAmount,
    minReceived: destMin,
    maxSlippageBps,
    path: quote.path.map(assetToString),
  };
  const pending = (txHash: string): SettlementRecord => ({
    ...terms, status: "PENDING", amountReceived: null, txHash, ledger: null,
  });
  try {
    const sent = await sendPathPaymentStrictSend(
      {
        sendAsset: quote.sendAsset,
        sendAmount: quote.sendAmount,
        destination,
        destAsset: usdc,
        destMin,
        path: quote.path,
      },
      { beforeSubmit: (txHash) => save(pending(txHash)) },
    );
    logger.info({ outcome: "confirmed", txHash: sent.txHash, ledger: sent.ledger }, "USDC settlement confirmed");
    return {
      ...terms,
      status: "CONFIRMED",
      amountSent: sent.sentAmount,
      amountReceived: sent.receivedAmount,
      txHash: sent.txHash,
      ledger: sent.ledger,
    };
  } catch (err) {
    if (!(err instanceof PathPaymentOutcomeUnknownError)) throw err;
    logger.warn({ outcome: "unclear", txHash: err.txHash }, "USDC settlement sent but not confirmed; left to the worker");
    return pending(err.txHash);
  }
}
