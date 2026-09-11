"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Hash } from "@/components/ui/Hash";
import { TableScroll } from "@/components/ui/TableScroll";

const inputCls =
  "w-full bg-surface border border-outline rounded-lg px-3 py-2 text-body-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none";
const btn =
  "rounded-lg font-bold px-3 py-2 text-body-sm active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed";
const th = "text-left text-label-mono uppercase tracking-widest font-bold text-on-surface-variant px-4 py-3";
const td = "px-4 py-3 text-body-sm text-on-surface align-top";

export type LockedPayoutRow = {
  id: string;
  tenantId: string;
  intentId: string;
  recipientRef: string;
  sourceAmount: string;
  sourceAsset: string;
  payoutMethod: string | null;
  sppPayoutMode: string | null;
  sppPayoutTxHash: string | null;
  sppPayoutLockedAt: string | null;
};

/**
 * Payouts locked as "outcome unknown" (#279). The worker settles/releases the
 * ones it can decide from chain state; what is left here needs a human:
 * no tx hash to check, a bank-path payout, or an RPC that keeps failing.
 */
export function SppPayoutsPanel({ rows, csrfToken }: { rows: LockedPayoutRow[]; csrfToken: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [draft, setDraft] = useState<Record<string, { txHash: string; confirm: string; reason: string }>>({});

  const d = (id: string) => draft[id] ?? { txHash: "", confirm: "", reason: "" };
  const set = (id: string, patch: Partial<{ txHash: string; confirm: string; reason: string }>) =>
    setDraft((prev) => ({ ...prev, [id]: { ...d(id), ...patch } }));

  async function act(id: string, body: Record<string, string>) {
    setBusy(id);
    setMsg(null);
    try {
      const res = await fetch(`/api/admin/spp-payouts/${id}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify(body),
      });
      const json = (await res.json().catch(() => ({}))) as { outcome?: string; detail?: string };
      if (res.ok) {
        setMsg({ ok: true, text: `Payout ${id} ${json.outcome}.` });
        router.refresh();
      } else {
        setMsg({ ok: false, text: json.detail ?? `Request failed (${res.status}).` });
      }
    } catch {
      setMsg({ ok: false, text: "Network error." });
    } finally {
      setBusy(null);
    }
  }

  if (rows.length === 0) {
    return <p className="text-body-sm text-on-surface-variant">No SPP payouts are waiting for reconciliation.</p>;
  }

  return (
    <div className="space-y-4">
      {msg && <p className={`text-body-sm ${msg.ok ? "text-primary" : "text-error"}`}>{msg.text}</p>}
      <TableScroll>
        <table className="w-full border-collapse">
          <thead className="bg-surface-container-low border-b border-outline-variant">
            <tr>
              <th className={th}>Payment</th>
              <th className={th}>Amount</th>
              <th className={th}>Mode</th>
              <th className={th}>Locked</th>
              <th className={th}>Tx</th>
              <th className={th}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-outline-variant/50 last:border-0">
                <td className={td}>
                  <Hash value={r.id} copy />
                  <div className="text-on-surface-variant">{r.recipientRef} · tenant <Hash value={r.tenantId} /></div>
                </td>
                <td className={`${td} font-mono whitespace-nowrap`}>{r.sourceAmount} {r.sourceAsset}</td>
                <td className={td}>
                  {r.payoutMethod === "POOL_BANK" ? "bank (manual)" : r.sppPayoutMode ?? "—"}
                </td>
                <td className={`${td} whitespace-nowrap text-on-surface-variant`}>{r.sppPayoutLockedAt ? new Date(r.sppPayoutLockedAt).toISOString().slice(0, 16).replace("T", " ") : "—"}</td>
                <td className={td}>{r.sppPayoutTxHash ? <Hash value={r.sppPayoutTxHash} copy /> : <span className="text-on-surface-variant">unknown</span>}</td>
                <td className={`${td} min-w-[18rem]`}>
                  <div className="flex flex-col gap-2">
                    {r.payoutMethod !== "POOL_BANK" && (
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input className={inputCls} placeholder="tx hash (64 hex) — verified on-chain" value={d(r.id).txHash || r.sppPayoutTxHash || ""} onChange={(e) => set(r.id, { txHash: e.target.value })} />
                        <button type="button" disabled={busy === r.id} className={`${btn} bg-primary text-on-primary`} onClick={() => act(r.id, { action: "settle", txHash: (d(r.id).txHash || r.sppPayoutTxHash || "").trim() })}>
                          Mark settled
                        </button>
                      </div>
                    )}
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input className={inputCls} placeholder="retype payment id to release" value={d(r.id).confirm} onChange={(e) => set(r.id, { confirm: e.target.value })} />
                      <input className={inputCls} placeholder="reason" value={d(r.id).reason} onChange={(e) => set(r.id, { reason: e.target.value })} />
                      <button type="button" disabled={busy === r.id || d(r.id).confirm !== r.id || d(r.id).reason.trim().length < 3} className={`${btn} border border-error text-error hover:bg-error hover:text-on-error`} onClick={() => act(r.id, { action: "release", confirm: d(r.id).confirm, reason: d(r.id).reason })}>
                        Release claim
                      </button>
                    </div>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </div>
  );
}
