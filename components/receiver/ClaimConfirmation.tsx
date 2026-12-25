import type { JSX } from "react";

import { Icon } from "@/components/ui/Icon";

/** Destination amount block shared by the pool-wallet and fiat receipts. */
export type ClaimReceipt = {
  amounts: { destination: { currency: string; value: string } };
};

export type ClaimResult = {
  method: "wallet" | "bank";
  txHash: string;
  explorerUrl: string;
  paymentId?: string;
  receipt?: ClaimReceipt;
};

const CURRENCY_SYMBOL: Record<string, string> = { PHP: "₱", USD: "$", EUR: "€" };

/** "₱1,250.00 received" when we know the symbol, else "1250.00 PHP received". */
function receivedHeadline(dest: { currency: string; value: string }): string {
  const symbol = CURRENCY_SYMBOL[dest.currency];
  return symbol ? `${symbol}${dest.value} received` : `${dest.value} ${dest.currency} received`;
}

/**
 * Recipient-facing success screen (#190) — the warm end of the demo. A **bank**
 * cash-out leads with "₱{amount} received"; a **wallet** payout confirms the
 * funds landed in the recipient's Stellar wallet. The explorer link and on-chain
 * receipt are kept as secondary proof, not the headline.
 */
export function ClaimConfirmation({ result }: { result: ClaimResult }): JSX.Element {
  const dest = result.receipt?.amounts.destination;
  const headline =
    result.method === "bank"
      ? dest
        ? receivedHeadline(dest)
        : "Payment received"
      : dest
        ? `${dest.value} ${dest.currency} sent to your wallet`
        : "Paid to your wallet";
  const sub =
    result.method === "bank"
      ? "The bank payout is simulated in this test version. No real money was sent."
      : "The funds are in your Stellar wallet now.";

  return (
    <div
      role="status"
      className="rounded-xl border border-primary/30 bg-primary/5 p-5 flex flex-col items-center gap-3 text-center"
    >
      <span className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-primary/10">
        <Icon name="check_circle" fill className="text-[32px] text-primary" />
      </span>
      <div className="flex flex-col gap-1">
        <p className="font-geist text-headline-md text-on-surface">{headline}</p>
        <p className="text-body-sm text-on-surface-variant">{sub}</p>
      </div>
      <span className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3 py-1 text-label-mono uppercase tracking-widest text-on-primary">
        <Icon name="task_alt" className="text-[16px]" />
        Paid
      </span>
      <div className="flex flex-wrap items-center justify-center gap-4 text-body-sm">
        <a
          href={result.explorerUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline"
        >
          <Icon name="open_in_new" className="text-[16px]" />
          View transaction
        </a>
        {result.receipt && <span className="text-on-surface-variant">On-chain receipt issued</span>}
      </div>
    </div>
  );
}
