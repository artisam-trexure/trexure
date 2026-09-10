"use client";

import { useActionState, type JSX } from "react";

import { employeeActivateAction, type EmployeeActivateState } from "./actions";

const INITIAL: EmployeeActivateState = { error: null };

const inputCls =
  "bg-surface border border-outline rounded-lg px-4 py-2.5 text-body-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none";
const labelCls = "text-label-mono uppercase tracking-widest font-bold text-on-surface-variant/70";

export function ActivateForm({ token }: { token: string }): JSX.Element {
  const [state, action, pending] = useActionState(employeeActivateAction, INITIAL);

  return (
    <form action={action} className="flex flex-col gap-4">
      {/* The token is the credential — it rides in the form, never in a log. */}
      <input type="hidden" name="token" value={token} />

      <div className="flex flex-col gap-1.5">
        <label htmlFor="password" className={labelCls}>
          Choose a password
        </label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={12}
          className={inputCls}
        />
        <span className="text-body-sm text-on-surface-variant">At least 12 characters.</span>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="confirm" className={labelCls}>
          Confirm password
        </label>
        <input
          id="confirm"
          name="confirm"
          type="password"
          autoComplete="new-password"
          required
          minLength={12}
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
        {pending ? "Setting password…" : "Set password"}
      </button>
    </form>
  );
}
