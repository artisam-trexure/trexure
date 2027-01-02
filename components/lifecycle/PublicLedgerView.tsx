"use client";

import type { JSX } from "react";
import { Icon } from "@/components/ui/Icon";
import { TransactionCard } from "@/components/TransactionCard";
import { Hash } from "@/components/ui/Hash";

/** Decoy values: the real ones are not on the ledger. */
const SHIELDED_ROWS = [
  { label: "Your company", value: "••••••••••••••••" },
  { label: "Recipient", value: "••••••••••••••••" },
];

/**
 * What the public ledger shows of a payment. The amount and asset are plain
 * arguments of `shielded_transfer`, so they must never be presented as hidden.
 */
export function PublicLedgerView({
  proofHash,
  amount,
}: {
  proofHash: string | null;
  amount: string;
}): JSX.Element {
  return (
    <div className="trx-view-enter flex flex-col gap-stack-md">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <h2 className="font-geist text-headline-md text-on-surface">Public Ledger View</h2>
          <span className="inline-flex items-center gap-1.5 bg-accent/10 text-accent border border-accent/30 rounded-full px-3 py-1 text-label-mono font-bold">
            <Icon name="lock" className="text-[14px]" />
            Shielded
          </span>
        </div>
      </div>
      <p className="text-body-md text-on-surface-variant max-w-2xl">
        This is what anyone can see on the public Stellar ledger: a proof hash and the amount. If the payment settles in USDC, that exchange and its amounts are public too. None of it shows your company’s name or who you paid.
      </p>

      <div className="bg-surface border border-outline-variant rounded-xl p-8 shadow-xl shadow-black/5 flex flex-col gap-stack-md">
        <div>
          <p className="text-label-mono uppercase tracking-widest font-bold text-primary/70">Proof Hash</p>
          <p className="mt-1 min-w-0 text-code-block text-on-surface/80">
            {proofHash ? <Hash value={proofHash} copy /> : "awaiting on-chain confirmation…"}
          </p>
        </div>
        <div>
          <p className="text-label-mono uppercase tracking-widest font-bold text-primary/70">Amount (public)</p>
          <p className="mt-1 text-code-block text-on-surface/80">{amount}</p>
        </div>
        <TransactionCard rows={SHIELDED_ROWS} shielded />
      </div>
    </div>
  );
}
