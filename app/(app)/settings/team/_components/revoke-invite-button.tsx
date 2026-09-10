"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

export function RevokeInviteButton({ id, csrfToken }: { id: string; csrfToken: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function revoke() {
    setBusy(true);
    try {
      const res = await fetch(`/api/team/invitations/${id}`, {
        method: "DELETE",
        headers: { "x-csrf-token": csrfToken },
      });
      if (res.ok) router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      disabled={busy}
      onClick={revoke}
      className="text-error border border-error/30 rounded-lg px-3 py-1.5 text-body-sm hover:bg-error hover:text-on-error active:scale-95 transition-all disabled:opacity-50"
    >
      {busy ? "Revoking…" : "Revoke"}
    </button>
  );
}
