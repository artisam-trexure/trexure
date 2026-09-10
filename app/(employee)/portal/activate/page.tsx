import type { JSX } from "react";

import { ActivateForm } from "./ActivateForm";

export const dynamic = "force-dynamic";

/**
 * Set the first password for a pay portal (#233).
 *
 * Public by design: the `?t=` token IS the credential, and an employee setting
 * their first password has no session yet — the same shape as `/invite` (#227)
 * and `/claim/access` (#184). The page never reveals whether the token is valid;
 * that is decided on submit, with one message for unknown, expired and used.
 */
export default async function EmployeeActivatePage({
  searchParams,
}: {
  searchParams: Promise<{ t?: string }>;
}): Promise<JSX.Element> {
  const { t } = await searchParams;

  return (
    <div className="mx-auto w-full max-w-md">
      <div className="bg-surface border border-outline-variant rounded-xl p-8 shadow-xl shadow-black/5">
        <div className="mb-6">
          <h1 className="font-geist text-headline-sm text-on-surface">Set your password</h1>
          <p className="mt-1 text-body-sm text-on-surface-variant">
            This is your own portal — your employer cannot see this password.
          </p>
        </div>
        {t ? (
          <ActivateForm token={t} />
        ) : (
          <p className="text-body-sm text-on-surface-variant">
            This link is missing its activation code. Open the link from your email exactly as it was sent, or
            ask your employer to send a new one.
          </p>
        )}
      </div>
    </div>
  );
}
