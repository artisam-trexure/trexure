import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import type { JSX } from "react";

import { requireSession } from "@/lib/auth/session";
import { hasRole, TEAM_ROLES, ROLE_LABELS } from "@/lib/auth/roles";
import { CSRF_COOKIE_NAME } from "@/lib/auth/csrf";
import { getTeamView } from "./_lib/team-view";
import { InviteMemberPanel } from "./_components/invite-member-panel";
import { MemberRow } from "./_components/member-row";
import { RevokeInviteButton } from "./_components/revoke-invite-button";
import { TableScroll } from "@/components/ui/TableScroll";

export const dynamic = "force-dynamic";

const th = "text-left text-label-mono uppercase tracking-widest font-bold text-on-surface-variant px-4 py-3";
const td = "px-4 py-3 text-body-sm text-on-surface";

export default async function TeamPage(): Promise<JSX.Element> {
  const user = await requireSession();
  // ADMIN-only route: a non-admin gets a 404, not a "you can't see this".
  if (!hasRole(user, TEAM_ROLES)) notFound();

  const { members, invites } = await getTeamView(user.tenantId);
  const csrfToken = (await cookies()).get(CSRF_COOKIE_NAME)?.value ?? "";
  const activeAdmins = members.filter((m) => m.role === "ADMIN" && !m.deactivatedAt).length;

  return (
    <main className="p-margin-desktop max-w-4xl mx-auto space-y-stack-lg">
      <h1 className="font-geist text-headline-lg text-on-surface">Team</h1>

      <InviteMemberPanel csrfToken={csrfToken} />

      <section className="bg-surface border border-outline-variant rounded-xl shadow-xl shadow-black/5 overflow-hidden">
        <h2 className="font-geist text-headline-md text-on-surface px-4 pt-6 pb-4">Members</h2>
        <TableScroll>
          <table className="w-full border-collapse">
            <thead className="bg-surface-container-low border-y border-outline-variant">
              <tr>
                <th className={th}>User</th>
                <th className={th}>Role</th>
                <th className={th}>Status</th>
                <th className={th}></th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => (
                <MemberRow
                  key={m.id}
                  id={m.id}
                  username={m.username}
                  role={m.role}
                  deactivated={m.deactivatedAt !== null}
                  isSelf={m.id === user.id}
                  lastAdmin={m.role === "ADMIN" && activeAdmins <= 1}
                  csrfToken={csrfToken}
                />
              ))}
            </tbody>
          </table>
        </TableScroll>
      </section>

      <section className="bg-surface border border-outline-variant rounded-xl shadow-xl shadow-black/5 overflow-hidden">
        <h2 className="font-geist text-headline-md text-on-surface px-4 pt-6 pb-4">Pending invitations</h2>
        <TableScroll>
          <table className="w-full border-collapse">
            <thead className="bg-surface-container-low border-y border-outline-variant">
              <tr>
                <th className={th}>Email</th>
                <th className={th}>Role</th>
                <th className={th}>Expires</th>
                <th className={th}></th>
              </tr>
            </thead>
            <tbody>
              {invites.length === 0 && (
                <tr><td className={`${td} text-on-surface-variant`} colSpan={4}>No pending invitations.</td></tr>
              )}
              {invites.map((i) => (
                <tr key={i.id} className="border-b border-outline-variant last:border-0">
                  <td className={`${td} font-mono`}>{i.email}</td>
                  <td className={td}>{ROLE_LABELS[i.role]}</td>
                  <td className={`${td} font-mono text-on-surface-variant`}>{i.expiresAt.toISOString().slice(0, 10)}</td>
                  <td className={`${td} text-right`}><RevokeInviteButton id={i.id} csrfToken={csrfToken} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      </section>
    </main>
  );
}
