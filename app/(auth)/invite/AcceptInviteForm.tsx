"use client";

import { useState, type FormEvent, type JSX } from "react";
import { useRouter } from "next/navigation";

const FIELDS = [
  {
    id: "username",
    label: "Username",
    type: "text",
    autoComplete: "username",
    hint: "3–64 chars: letters, digits, dot, dash, underscore.",
  },
  {
    id: "password",
    label: "Password",
    type: "password",
    autoComplete: "new-password",
    hint: "At least 12 characters.",
  },
] as const;

/**
 * Posts the invite token in the request BODY — never as an ambient cookie — which
 * is what makes `/api/team/invitations/accept` CSRF-exempt by construction.
 */
export function AcceptInviteForm({ token }: { token: string }): JSX.Element {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPending(true);
    setError(null);
    const form = new FormData(e.currentTarget);
    try {
      const res = await fetch("/api/team/invitations/accept", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token,
          username: String(form.get("username") ?? ""),
          password: String(form.get("password") ?? ""),
        }),
      });
      if (!res.ok) {
        const problem = (await res.json().catch(() => null)) as { detail?: string } | null;
        setError(problem?.detail ?? "Could not accept the invitation.");
        return;
      }
      router.replace("/");
      router.refresh();
    } catch {
      setError("Network error.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      {FIELDS.map((f) => (
        <div key={f.id} className="flex flex-col gap-1.5">
          <label
            htmlFor={f.id}
            className="text-label-mono uppercase tracking-widest font-bold text-on-surface-variant/70"
          >
            {f.label}
          </label>
          <input
            id={f.id}
            name={f.id}
            type={f.type}
            autoComplete={f.autoComplete}
            required
            className="bg-surface border border-outline rounded-lg px-4 py-2.5 text-body-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none"
          />
          <p className="text-body-sm text-on-surface-variant/60">{f.hint}</p>
        </div>
      ))}
      {error && (
        <p role="alert" className="text-body-sm text-error bg-error-container rounded-lg px-3 py-2">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={pending}
        className="mt-2 bg-primary text-on-primary rounded-lg font-bold px-6 py-2.5 shadow-lg shadow-primary/10 hover:opacity-90 active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        {pending ? "Joining…" : "Accept invitation"}
      </button>
    </form>
  );
}
