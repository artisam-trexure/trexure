"use client";

import { useState, type JSX } from "react";

import { apiPost, ApiError } from "@/lib/api/client";
import { connectWallet, WalletError } from "@/lib/wallet/wallet-kit";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { ClaimConfirmation, type ClaimResult } from "@/components/receiver/ClaimConfirmation";

const NOTE_PREFIX = "trexure-note-v1-";

type Method = "wallet" | "bank";

const inputCls =
  "w-full rounded-lg bg-surface-container-low border border-outline-variant px-3.5 py-2.5 text-body-md text-on-surface placeholder:text-on-surface-variant/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
const labelCls = "text-label-mono uppercase tracking-widest text-on-surface-variant/70";

export function ClaimForm({
  csrfToken,
  initialNote = "",
  claimToken,
}: {
  csrfToken: string;
  initialNote?: string;
  /**
   * The emailed link's token, when the claimant arrived via `/claim/access?t=`
   * (#184). Sent with the claim so a recipient with no account can cash out;
   * absent for a signed-in receiver, who authenticates by session instead.
   */
  claimToken?: string;
}): JSX.Element {
  const [note, setNote] = useState(initialNote);
  const [method, setMethod] = useState<Method>("wallet");
  const [address, setAddress] = useState("");
  const [bankCode, setBankCode] = useState("");
  const [accountName, setAccountName] = useState("");
  const [accountNumber, setAccountNumber] = useState("");

  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<ClaimResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [connectErr, setConnectErr] = useState<string | null>(null);

  // Open the wallet picker (Freighter / LOBSTR / xBull / …) and auto-fill the
  // payout address. Wallets sign client-side — no private key reaches our
  // servers (#185).
  async function handleConnectWallet() {
    setConnecting(true);
    setConnectErr(null);
    try {
      setAddress(await connectWallet());
    } catch (e) {
      setConnectErr(e instanceof WalletError ? e.message : "Could not connect a wallet.");
    } finally {
      setConnecting(false);
    }
  }

  // Light client-side gate; the server does the authoritative validation.
  const noteOk = note.trim().startsWith(NOTE_PREFIX) && note.trim().length > NOTE_PREFIX.length + 100;
  const walletOk = /^G[A-Z2-7]{55}$/.test(address.trim());
  const bankOk = bankCode.trim() && accountName.trim() && accountNumber.trim().length >= 4;
  const canSubmit = !pending && noteOk && (method === "wallet" ? walletOk : Boolean(bankOk));

  async function onSubmit() {
    setPending(true);
    setError(null);
    setResult(null);
    try {
      const payout =
        method === "wallet"
          ? { method: "wallet" as const, address: address.trim() }
          : {
              method: "bank" as const,
              bankCode: bankCode.trim(),
              accountName: accountName.trim(),
              accountNumber: accountNumber.trim(),
            };
      const body = claimToken ? { note: note.trim(), payout, claimToken } : { note: note.trim(), payout };
      setResult(await apiPost<ClaimResult>("/api/claim", body, csrfToken));
    } catch (e) {
      setError(e instanceof ApiError ? e.detail ?? e.message : "Something went wrong");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="bg-surface border border-outline-variant rounded-xl p-6 shadow-xl shadow-black/5 flex flex-col gap-5 max-w-xl">
      <label className="flex flex-col gap-1.5">
        <span className={labelCls}>Your note</span>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          placeholder="trexure-note-v1-…"
          className={`${inputCls} font-mono resize-none`}
        />
        {note.trim() && !noteOk && (
          <span className="text-body-sm text-error">That doesn&apos;t look like a valid trexure note.</span>
        )}
      </label>

      <div className="flex flex-col gap-2">
        <span className={labelCls}>Pay me to</span>
        <div className="flex rounded-lg border border-outline-variant p-1 text-body-sm">
          <button
            type="button"
            onClick={() => setMethod("wallet")}
            className={`flex-1 rounded-md py-1.5 font-medium inline-flex items-center justify-center gap-1.5 ${method === "wallet" ? "bg-primary text-on-primary" : "text-on-surface-variant"}`}
          >
            <Icon name="account_balance_wallet" className="text-[18px]" />
            Crypto wallet
          </button>
          <button
            type="button"
            onClick={() => setMethod("bank")}
            className={`flex-1 rounded-md py-1.5 font-medium inline-flex items-center justify-center gap-1.5 ${method === "bank" ? "bg-primary text-on-primary" : "text-on-surface-variant"}`}
          >
            <Icon name="account_balance" className="text-[18px]" />
            PH bank account
          </button>
        </div>
      </div>

      {method === "wallet" ? (
        <label className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className={labelCls}>Stellar address (G…)</span>
            <button
              type="button"
              onClick={handleConnectWallet}
              disabled={connecting}
              className="inline-flex items-center gap-1.5 rounded-lg border border-outline-variant px-2.5 py-1 text-body-sm text-on-surface-variant hover:text-on-surface disabled:opacity-50"
            >
              <Icon
                name={connecting ? "progress_activity" : "account_balance_wallet"}
                className={connecting ? "text-[16px] animate-spin" : "text-[16px]"}
              />
              {connecting ? "Connecting…" : "Connect wallet"}
            </button>
          </div>
          <input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="G…"
            className={`${inputCls} font-mono`}
          />
          {connectErr && <span className="text-body-sm text-error">{connectErr}</span>}
          {address.trim() && !walletOk && (
            <span className="text-body-sm text-error">Enter a valid Stellar public key (G…, 56 chars).</span>
          )}
        </label>
      ) : (
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5">
            <span className={labelCls}>Bank code</span>
            <input value={bankCode} onChange={(e) => setBankCode(e.target.value)} placeholder="e.g. BDO" className={inputCls} />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={labelCls}>Account name</span>
            <input value={accountName} onChange={(e) => setAccountName(e.target.value)} placeholder="Full name" className={inputCls} />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={labelCls}>Account number</span>
            <input value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} placeholder="Account number" className={`${inputCls} font-mono`} />
          </label>
        </div>
      )}

      <Button variant="primary" onClick={onSubmit} disabled={!canSubmit}>
        <Icon name={pending ? "progress_activity" : "redeem"} className={pending ? "text-[20px] animate-spin" : "text-[20px]"} />
        {pending ? "Submitting…" : "Claim my payment"}
      </Button>

      {error && <p className="text-body-sm text-error">{error}</p>}
      {result && <ClaimConfirmation result={result} />}
    </div>
  );
}
