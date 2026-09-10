"use client";

import { useState, type JSX } from "react";
import { useRouter } from "next/navigation";

/**
 * The mutating controls on a run (#246).
 *
 * Every one of these is a thin caller of an endpoint that owns the rule. The
 * server refuses an invalid transition with a typed `AppError` and this surfaces
 * that refusal rather than re-deciding it — the one exception being that the
 * Approve control is not rendered for the run's own creator, which is an
 * affordance on top of a server-side guarantee, never a replacement for it.
 */
function useAction(csrfToken: string) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (url: string, body?: unknown) => {
    // A missing CSRF cookie fails every action identically to a real refusal,
    // and "That didn't go through" sends the user looking in the wrong place.
    if (!csrfToken) {
      setError("Your session looks stale. Reload the page, or sign in again.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "x-csrf-token": csrfToken,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { detail?: string; title?: string } | null;
        setError(body?.detail ?? body?.title ?? "That didn't go through.");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error.");
    } finally {
      setBusy(false);
    }
  };

  return { run, busy, error };
}

const primaryCls =
  "rounded-lg bg-primary px-5 py-2.5 font-bold text-on-primary hover:opacity-90 active:scale-95 transition-all disabled:opacity-50";

export function ApproveButton({ runId, csrfToken }: { runId: string; csrfToken: string }): JSX.Element {
  const { run, busy, error } = useAction(csrfToken);
  return (
    <div className="flex flex-col gap-2">
      <button type="button" disabled={busy} onClick={() => run(`/api/payroll/runs/${runId}/approve`)} className={primaryCls}>
        {busy ? "Approving…" : "Approve run"}
      </button>
      {error && <p role="alert" className="text-body-sm text-error">{error}</p>}
    </div>
  );
}

/**
 * Execute, behind a confirmation that re-states what is about to happen.
 *
 * This is the only irreversible control in the stack: #232 is explicit that a
 * PAID line with a `paymentId` is final, and there is no reversal. Everything
 * underneath is careful about that — dual control, two idempotency guards,
 * release-on-throw — and a bare button is the one place the UI would be less
 * careful than the module it drives.
 *
 * The confirm label carries the amount and the headcount rather than asking
 * "are you sure?", because a generic prompt trains people to click through it.
 * The number is re-read at the moment of commitment, which is the whole point
 * of the step. It also sits where the Approve button was a refresh ago, so a
 * hand repeating the last click lands on a confirmation rather than a
 * disbursement.
 */
export function ExecuteButton({
  runId,
  csrfToken,
  payableCount,
  payableNet,
}: {
  runId: string;
  csrfToken: string;
  payableCount: number;
  payableNet: string;
}): JSX.Element {
  const { run, busy, error } = useAction(csrfToken);
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <div className="flex flex-col gap-2">
        <button type="button" onClick={() => setConfirming(true)} className={primaryCls}>
          Execute run
        </button>
        {error && <p role="alert" className="text-body-sm text-error">{error}</p>}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-primary/30 bg-primary/5 p-4">
      <p className="text-body-sm text-on-surface">
        This sends money and cannot be undone. A paid line is final — there is no reversal.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => run(`/api/payroll/runs/${runId}/execute`)}
          className={primaryCls}
        >
          {busy ? "Paying…" : `Pay ${payableNet} to ${payableCount} ${payableCount === 1 ? "employee" : "employees"}`}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setConfirming(false)}
          className="rounded-lg border border-outline px-5 py-2.5 text-body-sm text-on-surface-variant hover:bg-surface-container-low disabled:opacity-50"
        >
          Cancel
        </button>
      </div>
      {error && <p role="alert" className="text-body-sm text-error">{error}</p>}
    </div>
  );
}

/**
 * Recompute a draft against today's employee data.
 *
 * `previewRun` freezes each line's computation at preview (#232), so a draft
 * computed on Monday and approved on Friday pays Monday's numbers — a raise, a
 * new hire, or an advance disbursed midweek is not in it. This is the only way
 * to refresh one, and the same POST the new-run form makes, plus `runId`.
 */
export function RecomputeButton({
  runId,
  periodStart,
  periodEnd,
  payDate,
  csrfToken,
}: {
  runId: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  csrfToken: string;
}): JSX.Element {
  const { run, busy, error } = useAction(csrfToken);
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        disabled={busy}
        onClick={() => run("/api/payroll/runs", { runId, periodStart, periodEnd, payDate })}
        className="rounded-lg border border-outline px-5 py-2.5 text-body-sm text-on-surface-variant hover:bg-surface-container-low disabled:opacity-50"
      >
        {busy ? "Recomputing…" : "Recompute"}
      </button>
      {error && <p role="alert" className="text-body-sm text-error">{error}</p>}
    </div>
  );
}

export function RetryLineButton({
  runId,
  lineId,
  csrfToken,
}: {
  runId: string;
  lineId: string;
  csrfToken: string;
}): JSX.Element {
  const { run, busy, error } = useAction(csrfToken);
  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        disabled={busy}
        onClick={() => run(`/api/payroll/runs/${runId}/lines/${lineId}/retry`)}
        className="rounded-lg border border-primary/30 px-3 py-1.5 text-body-sm text-primary hover:bg-primary hover:text-on-primary active:scale-95 transition-all disabled:opacity-50"
      >
        {busy ? "Retrying…" : "Retry"}
      </button>
      {error && <p role="alert" className="text-body-sm text-error">{error}</p>}
    </div>
  );
}
