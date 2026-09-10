"use client";

import { useState, type JSX } from "react";
import { useRouter } from "next/navigation";

const inputCls =
  "bg-surface border border-outline rounded-lg px-4 py-2.5 text-body-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none";
const labelCls = "text-label-mono uppercase tracking-widest font-bold text-on-surface-variant/70";

/** The last day of the month a `yyyy-mm-dd` falls in. */
function endOfMonth(start: string): string {
  const [y, m] = start.split("-").map(Number);
  if (!y || !m) return "";
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/**
 * Period → preview (#246).
 *
 * The DRAFT run *is* the preview — #232 computes every line and commits
 * nothing — so this form creates it and lands on the run, rather than showing a
 * throwaway preview and asking the user to confirm the same numbers twice.
 */
export function NewRunForm({ csrfToken }: { csrfToken: string }): JSX.Element {
  const router = useRouter();
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [payDate, setPayDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Typing a start date fills the rest of the month and a pay date five days
  // later — the common case, all three still editable.
  function onStart(value: string) {
    setPeriodStart(value);
    const end = endOfMonth(value);
    if (!periodEnd && end) setPeriodEnd(end);
    if (!payDate && end) {
      const d = new Date(`${end}T00:00:00.000Z`);
      d.setUTCDate(d.getUTCDate() + 5);
      setPayDate(d.toISOString().slice(0, 10));
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/payroll/runs", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ periodStart, periodEnd, payDate }),
      });
      const body = (await res.json().catch(() => null)) as
        | { run?: { id: string }; detail?: string; title?: string }
        | null;

      if (!res.ok) {
        // Surface what the server said — it owns every rule here, and its
        // refusals are more specific than anything this form could guess.
        setError(body?.detail ?? body?.title ?? "Could not create the run.");
        return;
      }
      router.push(`/payroll/${body!.run!.id}`);
    } catch {
      setError("Network error.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="periodStart" className={labelCls}>Period start</label>
          <input
            id="periodStart"
            type="date"
            required
            value={periodStart}
            onChange={(e) => onStart(e.target.value)}
            className={inputCls}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="periodEnd" className={labelCls}>Period end</label>
          <input
            id="periodEnd"
            type="date"
            required
            value={periodEnd}
            onChange={(e) => setPeriodEnd(e.target.value)}
            className={inputCls}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="payDate" className={labelCls}>Pay date</label>
          <input
            id="payDate"
            type="date"
            required
            value={payDate}
            onChange={(e) => setPayDate(e.target.value)}
            className={inputCls}
          />
        </div>
      </div>

      {error && (
        <p role="alert" className="text-body-sm text-error">
          {error}
        </p>
      )}

      <div>
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-primary px-6 py-2.5 font-bold text-on-primary hover:opacity-90 active:scale-95 transition-all disabled:opacity-50"
        >
          {busy ? "Computing…" : "Preview run"}
        </button>
      </div>
    </form>
  );
}
