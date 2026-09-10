"use client";

import { useState, type JSX } from "react";
import { useRouter } from "next/navigation";

const inputCls =
  "bg-surface border border-outline rounded-lg px-4 py-2.5 text-body-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none";

export type Eligibility = {
  eligible: string;
  outstanding: string;
  currency: string;
  /** A decimal string, as `EligibilityView` carries it — `"2.5"` is 2.5%. */
  feePercent: string;
};

/**
 * `feePercent` of `amount`, to two decimals — what the advance costs.
 *
 * A display estimate only: the fee that binds is the one the server computes in
 * Decimal when it writes the row, and it is derived from the same policy
 * percentage this is given.
 */
function feeFor(amount: string, feePercent: string): number | null {
  const n = Number(amount);
  const pct = Number(feePercent);
  if (!Number.isFinite(n) || n <= 0 || !Number.isFinite(pct)) return null;
  return Math.round(n * pct) / 100;
}

/**
 * Request a salary advance (#249).
 *
 * The fee is shown **before** submitting, from the same `feePercent` the server
 * charges: an advance whose cost you discover afterwards is a worse product
 * than one you decline. The eligible ceiling is the server's own figure, and the
 * server recomputes it inside the transaction that writes the row — this input
 * bound is a courtesy, not the limit.
 */
export function RequestAdvance({
  eligibility,
  csrfToken,
}: {
  eligibility: Eligibility;
  csrfToken: string;
}): JSX.Element {
  const router = useRouter();
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const eligible = Number(eligibility.eligible);
  const fee = feeFor(amount, eligibility.feePercent);
  const total = fee !== null ? Number(amount) + fee : null;

  if (!(eligible > 0)) {
    return (
      <p className="text-body-sm text-on-surface-variant">
        You have nothing available to advance right now.
        {Number(eligibility.outstanding) > 0 && (
          <>
            {" "}
            You still owe{" "}
            <span className="font-mono text-on-surface">
              {eligibility.outstanding} {eligibility.currency}
            </span>{" "}
            on an earlier advance.
          </>
        )}
      </p>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!csrfToken) {
      setError("Your session looks stale. Reload the page, or sign in again.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/employee/advances", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ amount }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { detail?: string; title?: string } | null;
        // The server's refusal is more specific than anything this form could
        // guess — an over-limit 400 names the eligible amount.
        setError(body?.detail ?? body?.title ?? "Could not request the advance.");
        return;
      }
      setAmount("");
      router.refresh();
    } catch {
      setError("Network error.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <p className="text-body-sm text-on-surface-variant">
        You can request up to{" "}
        <span className="font-mono text-on-surface">
          {eligibility.eligible} {eligibility.currency}
        </span>{" "}
        of pay you have already earned this cycle
        {Number(eligibility.feePercent) > 0 && <> · {eligibility.feePercent}% fee</>}.
      </p>

      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="advance-amount" className="text-label-mono uppercase tracking-widest font-bold text-on-surface-variant/70">
            Amount
          </label>
          <input
            id="advance-amount"
            name="amount"
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0.01"
            max={eligibility.eligible}
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className={`${inputCls} w-40`}
          />
        </div>
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-primary px-5 py-2.5 font-bold text-on-primary hover:opacity-90 active:scale-95 transition-all disabled:opacity-50"
        >
          {busy ? "Requesting…" : "Request advance"}
        </button>
      </div>

      {fee !== null && (
        <p className="text-body-sm text-on-surface-variant">
          {fee > 0 ? (
            <>
              Fee <span className="font-mono text-on-surface">{fee.toFixed(2)}</span> · you repay{" "}
              <span className="font-mono text-on-surface">{total!.toFixed(2)} {eligibility.currency}</span> from
              your next pay.
            </>
          ) : (
            <>
              No fee · you repay{" "}
              <span className="font-mono text-on-surface">{total!.toFixed(2)} {eligibility.currency}</span> from
              your next pay.
            </>
          )}
        </p>
      )}

      {error && (
        <p role="alert" className="text-body-sm text-error">
          {error}
        </p>
      )}
    </form>
  );
}
