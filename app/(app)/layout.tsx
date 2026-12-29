import "server-only";
import type { JSX, ReactNode } from "react";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { env } from "@/lib/env";
import { SessionReplay } from "@/components/replay/SessionReplay";
import { AppShell } from "@/components/shell/AppShell";
import { replayConsent, replayToken } from "@/lib/replay/server";
import { logoutAction } from "./actions";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: ReactNode }): Promise<JSX.Element> {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const token = replayToken();

  return (
    <AppShell
      username={user.username}
      role={user.role}
      isPlatformAdmin={user.isPlatformAdmin}
      newPaymentsEnabled={env.ENABLE_NEW_PAYMENTS}
      poolRailEnabled={env.ENABLE_POOL_RAIL}
      yieldEnabled={env.ENABLE_YIELD}
      onLogout={logoutAction}
    >
      {children}
      {token && <SessionReplay token={token} userId={user.id} initialConsent={await replayConsent(user)} />}
    </AppShell>
  );
}
