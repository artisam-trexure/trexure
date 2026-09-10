"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

import { ROLES, ROLE_LABELS } from "@/lib/auth/roles";
import type { Role } from "@/lib/generated/prisma/client";

const td = "px-4 py-3 text-body-sm text-on-surface";

/**
 * One member row: change role, or deactivate/reactivate. Role and deactivate are
 * disabled for the signed-in admin's own row and for the workspace's last active
 * admin — the server enforces the same two rules, this just doesn't offer a click
 * that will 409. Deactivation is reversible: a deactivated row keeps a
 * Reactivate button, so a misclick never needs a manual database fix.
 */
export function MemberRow({
  id, username, role, deactivated, isSelf, lastAdmin, csrfToken,
}: {
  id: string;
  username: string;
  role: Role;
  deactivated: boolean;
  isSelf: boolean;
  lastAdmin: boolean;
  csrfToken: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = isSelf || deactivated;
  // Reactivating can never remove the last admin, so it is offered on any
  // deactivated row that isn't the caller's own.

  async function patch(body: Record<string, unknown>) {
    setBusy(true); setError(null);
    try {
      const res = await fetch(`/api/team/members/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const problem = (await res.json().catch(() => null)) as { detail?: string } | null;
        setError(problem?.detail ?? "Could not update this member.");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <tr className="border-b border-outline-variant last:border-0">
      <td className={`${td} font-mono`}>
        {username}
        {isSelf && <span className="ml-2 text-on-surface-variant">(you)</span>}
      </td>
      <td className={td}>
        <select
          aria-label={`Role for ${username}`}
          className="bg-surface border border-outline rounded-lg px-3 py-1.5 text-body-sm outline-none focus:border-primary disabled:opacity-50"
          value={role}
          disabled={busy || locked || (lastAdmin && !isSelf)}
          onChange={(e) => patch({ role: e.target.value })}
        >
          {ROLES.map((r) => (
            <option key={r} value={r}>{ROLE_LABELS[r]}</option>
          ))}
        </select>
        {error && <p className="mt-1 text-body-sm text-error">{error}</p>}
      </td>
      <td className={td}>
        {deactivated ? (
          <span className="bg-surface-container-highest text-on-surface-variant rounded text-[10px] font-bold uppercase tracking-widest px-2 py-1">Deactivated</span>
        ) : (
          <span className="bg-primary/20 text-primary rounded text-[10px] font-bold uppercase tracking-widest px-2 py-1">Active</span>
        )}
      </td>
      <td className={`${td} text-right`}>
        {deactivated && !isSelf && (
          <button
            type="button"
            disabled={busy}
            onClick={() => patch({ deactivate: false })}
            className="text-primary border border-primary/30 rounded-lg px-3 py-1.5 text-body-sm hover:bg-primary hover:text-on-primary active:scale-95 transition-all disabled:opacity-50"
          >
            {busy ? "Working…" : "Reactivate"}
          </button>
        )}
        {!locked && !lastAdmin && (
          <button
            type="button"
            disabled={busy}
            onClick={() => patch({ deactivate: true })}
            className="text-error border border-error/30 rounded-lg px-3 py-1.5 text-body-sm hover:bg-error hover:text-on-error active:scale-95 transition-all disabled:opacity-50"
          >
            {busy ? "Working…" : "Deactivate"}
          </button>
        )}
      </td>
    </tr>
  );
}
