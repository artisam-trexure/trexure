import Link from "next/link";
import { requireSession } from "../../../lib/auth/session";
import { hasRole, TEAM_ROLES, FINANCE_ROLES, SETTINGS_ROLES } from "../../../lib/auth/roles";
import { getSettingsView } from "../../../lib/settings/load";
import { ViewKeyForm } from "./_components/view-key-form";
import { AnchorConfigForm } from "./_components/anchor-config-form";
import { RotateSecretButton } from "./_components/rotate-secret-button";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const user = await requireSession();
  const canEdit = hasRole(user, SETTINGS_ROLES);
  const view = await getSettingsView(user.tenantId);

  return (
    <main className="max-w-4xl mx-auto space-y-stack-lg">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-geist text-headline-lg text-on-surface">Settings</h1>
        <div className="flex flex-wrap gap-3">
        {hasRole(user, FINANCE_ROLES) && (
          <Link
            href="/settings/activity"
            className="bg-surface border border-primary/20 text-primary rounded-lg font-bold px-6 py-2.5 hover:bg-primary hover:text-on-primary active:scale-95 transition-all"
          >
            Activity
          </Link>
        )}
        {hasRole(user, TEAM_ROLES) && (
          <Link
            href="/settings/team"
            className="bg-surface border border-primary/20 text-primary rounded-lg font-bold px-6 py-2.5 hover:bg-primary hover:text-on-primary active:scale-95 transition-all"
          >
            Team
          </Link>
        )}
        {canEdit && (
          <Link
            href="/settings/api-keys"
            className="bg-surface border border-primary/20 text-primary rounded-lg font-bold px-6 py-2.5 hover:bg-primary hover:text-on-primary active:scale-95 transition-all"
          >
            Manage API Keys
          </Link>
        )}
        </div>
      </div>

      {canEdit ? (
        <>
          <ViewKeyForm hasViewKey={view.hasViewKey} fingerprint={view.viewKeyFingerprint} />

          <AnchorConfigForm provider={view.anchor?.provider ?? null} />

          <section className="bg-surface border border-outline-variant rounded-xl p-8 shadow-xl shadow-black/5">
            <h2 className="font-geist text-headline-md text-on-surface mb-1">Webhook Secret Rotation</h2>
            <p className="text-body-sm text-on-surface-variant">
              Generate a fresh HMAC secret for inbound fiat callbacks. The new value is shown once.
            </p>
            <RotateSecretButton disabled={!view.anchor} />
          </section>
        </>
      ) : (
        <p className="bg-surface border border-outline-variant rounded-xl p-8 text-body-sm text-on-surface-variant">
          Only an Admin can change the view key, payout provider, webhook secret and API keys of this workspace.
        </p>
      )}
    </main>
  );
}
