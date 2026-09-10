import { notFound } from "next/navigation";
import type { JSX } from "react";

import { requireSession } from "@/lib/auth/session";
import { hasRole, FINANCE_ROLES } from "@/lib/auth/roles";
import { listAuditEntries, listAuditFilterOptions } from "@/lib/audit/feed";
import { ActivityFeed } from "./_components/activity-feed";

export const dynamic = "force-dynamic";

/**
 * Activity feed (#226) — the audit log the product has always been writing,
 * finally visible. ADMIN/FINANCE only; anyone else gets a 404 rather than a
 * "you can't see this", matching /settings/team.
 */
export default async function ActivityPage(): Promise<JSX.Element> {
  const user = await requireSession();
  if (!hasRole(user, FINANCE_ROLES)) notFound();

  const [first, filters] = await Promise.all([
    listAuditEntries(user.tenantId, { limit: 25 }),
    listAuditFilterOptions(user.tenantId),
  ]);

  return (
    <main className="p-margin-desktop max-w-4xl mx-auto space-y-stack-lg">
      <div>
        <h1 className="font-geist text-headline-lg text-on-surface">Activity</h1>
        <p className="mt-2 text-body-sm text-on-surface-variant">
          Every security-relevant action in this workspace, newest first.
        </p>
      </div>

      <ActivityFeed
        initialItems={first.items}
        initialCursor={first.nextCursor}
        actors={filters.actors}
        actions={filters.actions}
      />
    </main>
  );
}
