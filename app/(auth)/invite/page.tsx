import type { JSX } from "react";
import Link from "next/link";

import { Logo } from "@/components/ui/Logo";
import { PrivacyLink } from "@/components/ui/PrivacyLink";
import { ROLE_LABELS } from "@/lib/auth/roles";
import { authorizeInvitation } from "@/lib/team/invitation";
import { AcceptInviteForm } from "./AcceptInviteForm";

export const dynamic = "force-dynamic";

/**
 * Public invitation landing page (#227). The `?t=` token IS the credential — the
 * page resolves it here, exactly like the no-login claim/disclosure pages, so an
 * invitee (who by definition has no account yet) can accept without a session.
 * The token is never rendered into the page beyond the hidden form field that
 * posts it straight back.
 */
export default async function InvitePage({
  searchParams,
}: {
  searchParams: Promise<{ t?: string }>;
}): Promise<JSX.Element> {
  const { t } = await searchParams;
  const grant = await authorizeInvitation(t ?? "");

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-surface border border-outline-variant rounded-xl p-8 shadow-xl shadow-black/5">
        <div className="mb-8">
          <Logo />
          {grant ? (
            <>
              <p className="mt-3 text-label-mono uppercase tracking-widest font-bold text-primary/70">
                Join {grant.tenantName}
              </p>
              <p className="mt-3 text-body-sm text-on-surface-variant">
                You were invited as <strong>{ROLE_LABELS[grant.role]}</strong>. Pick a username and
                password — you&apos;ll join the existing workspace, not a new one.
              </p>
            </>
          ) : (
            <>
              <p className="mt-3 text-label-mono uppercase tracking-widest font-bold text-error">
                Invitation unavailable
              </p>
              <p className="mt-3 text-body-sm text-on-surface-variant">
                This invitation link is invalid, expired, or has already been used. Ask an admin of
                the workspace to send you a new one.
              </p>
            </>
          )}
        </div>

        {grant && <AcceptInviteForm token={t ?? ""} />}

        <p className="mt-6 text-body-sm text-on-surface-variant">
          Already have an account?{" "}
          <Link href="/login" className="text-primary font-bold hover:underline">
            Sign in
          </Link>
        </p>
        <PrivacyLink className="mt-3" />
      </div>
    </div>
  );
}
