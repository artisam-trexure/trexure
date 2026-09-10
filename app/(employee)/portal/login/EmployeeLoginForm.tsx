"use client";

import { useActionState, type JSX } from "react";

import { employeeLoginAction, type EmployeeLoginState } from "./actions";

const INITIAL: EmployeeLoginState = { error: null };

const inputCls =
  "bg-surface border border-outline rounded-lg px-4 py-2.5 text-body-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none";
const labelCls = "text-label-mono uppercase tracking-widest font-bold text-on-surface-variant/70";

export function EmployeeLoginForm({ next = "/portal" }: { next?: string }): JSX.Element {
  const [state, action, pending] = useActionState(employeeLoginAction, INITIAL);

  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="next" value={next} />

      <div className="flex flex-col gap-1.5">
        <label htmlFor="email" className={labelCls}>
          Work email
        </label>
        <input id="email" name="email" type="email" autoComplete="email" required className={inputCls} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="password" className={labelCls}>
          Password
        </label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          className={inputCls}
        />
      </div>

      {state.error && (
        <p role="alert" className="text-body-sm text-error">
          {state.error}
        </p>
      )}

      <button
        type="submit"
        disabled={pending}
        className="bg-primary text-on-primary rounded-lg font-bold px-6 py-2.5 hover:opacity-90 active:scale-95 transition-all disabled:opacity-50"
      >
        {pending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
