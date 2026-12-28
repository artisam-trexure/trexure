import "server-only";

/**
 * Settle a USDC payment (#321): the operator swaps XLM through Stellar's
 * built-in exchange and the USDC arrives in SETTLEMENT_ACCOUNT.
 *
 * Order: can the account receive it → what does it cost → what is the least we
 * accept → send. Everything up to the send only reads, so a refusal there moves
 * nothing. Returns only for an applied transfer.
 */
import { env } from "../env";
import { logger } from "../log";
import { assetToString } from "./assets";
import { quoteStrictReceive, settlementUsdc } from "./path-payment";
import { sendPathPaymentStrictSend } from "./path-payment-send";
import { minReceived } from "./slippage";
import { assertCanReceive } from "./trustline";

/** A confirmed settlement, in the shape `PaymentSettlement` stores. */
export type SettlementRecord = {
  status: "CONFIRMED";
  sendAsset: string;
  receiveAsset: string;
  amountSent: string;
  amountExpected: string;
  minReceived: string;
  amountReceived: string;
  maxSlippageBps: number;
  path: string[];
  txHash: string;
  ledger: number;
};

export async function settleInUsdc(amount: string): Promise<SettlementRecord> {
  const destination = env.SETTLEMENT_ACCOUNT;
  // lib/env.ts requires it when the flag is on; this narrows the type.
  if (!destination) throw new Error("SETTLEMENT_ACCOUNT is not set");

  const usdc = await settlementUsdc();
  await assertCanReceive(destination, usdc, amount);
  const quote = await quoteStrictReceive({ sendAsset: "native", destAsset: usdc, destAmount: amount });
  const maxSlippageBps = env.SETTLEMENT_MAX_SLIPPAGE_BPS;
  const destMin = minReceived(amount, maxSlippageBps);

  const sent = await sendPathPaymentStrictSend({
    sendAsset: quote.sendAsset,
    sendAmount: quote.sendAmount,
    destination,
    destAsset: usdc,
    destMin,
    path: quote.path,
  });
  logger.info({ txHash: sent.txHash, ledger: sent.ledger }, "USDC settlement confirmed");

  return {
    status: "CONFIRMED",
    sendAsset: assetToString(quote.sendAsset),
    receiveAsset: assetToString(usdc),
    amountSent: sent.sentAmount,
    amountExpected: quote.destAmount,
    minReceived: destMin,
    amountReceived: sent.receivedAmount,
    maxSlippageBps,
    path: quote.path.map(assetToString),
    txHash: sent.txHash,
    ledger: sent.ledger,
  };
}
