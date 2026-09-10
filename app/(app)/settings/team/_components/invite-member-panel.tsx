"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

import { ROLES, ROLE_LABELS, ROLE_DESCRIPTIONS } from "@/lib/auth/roles";
import type { Role } from "@/lib/generated/prisma/client";

const inputCls =
  "flex-1 bg-surface border border-outline rounded-lg px-4 py-2.5 text-body-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none";
const primaryBtn =
  "bg-primary text-on-primary rounded-lg font-bold px-6 py-2.5 shadow-lg shadow-primary/10 hover:opacity-90 active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed";

export function InviteMemberPanel({ csrfToken }: { csrfToken: string }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("VIEWER");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function invite() {
    setBusy(true); setError(null); setNotice(null);
    try {
      const res = await fetch("/api/team/invitations", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ email, role }),
      });
      if (!res.ok) {
        const problem = (await res.json().catch(() => null)) as { detail?: string } | null;
        setError(problem?.detail ?? "Could not send the invitation.");
        return;
      }
      const data = (await res.json()) as { email: string; delivered: boolean };
      setNotice(
        data.delivered
          ? `Invitation sent to ${data.email}.`
          : `Invitation created for ${data.email}, but the email could not be delivered. Re-send it.`,
      );
      setEmail("");
      router.refresh();
    } catch {
      setError("Network error.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="bg-surface border border-outline-variant rounded-xl p-8 shadow-xl shadow-black/5">
      <h2 className="font-geist text-headline-md text-on-surface mb-1">Invite a colleague</h2>
      <p className="text-body-sm text-on-surface-variant mb-6">
        They join <strong>this</strong> workspace. The link is single-use and expires in 7 days.
      </p>

      <div className="flex flex-col sm:flex-row gap-3">
        <input
          className={inputCls}
          type="email"
          aria-label="Email address"
          placeholder="colleague@company.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <select
          className="bg-surface border border-outline rounded-lg px-4 py-2.5 text-body-sm outline-none focus:border-primary"
          aria-label="Role"
          value={role}
          onChange={(e) => setRole(e.target.value as Role)}
        >
          {ROLES.map((r) => (
            <option key={r} value={r}>{ROLE_LABELS[r]}</option>
          ))}
        </select>
        <button className={primaryBtn} disabled={busy || email.trim().length === 0} onClick={invite}>
          {busy ? "Sending…" : "Send invite"}
        </button>
      </div>
      <p className="mt-3 text-body-sm text-on-surface-variant">{ROLE_DESCRIPTIONS[role]}</p>
      {error && <p className="mt-3 text-body-sm text-error">{error}</p>}
      {notice && <p className="mt-3 text-body-sm text-primary">{notice}</p>}
    </section>
  );
}
