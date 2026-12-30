import "server-only";
import { cookies } from "next/headers";
import { env } from "@/lib/env";
import type { SessionUser } from "@/lib/auth/session";
import { ANALYTICS_CONSENT_COOKIE, readConsent, type AnalyticsConsent } from "./consent";

/** PostHog's public project key when session replay is on (#327), else null. */
export const replayToken = (): string | null =>
  env.ENABLE_SESSION_REPLAY ? (env.POSTHOG_KEY ?? null) : null;

/** Whether there is anything to ask consent for (#343). */
export const analyticsOffered = (): boolean =>
  Boolean(env.POSTHOG_KEY) && (env.ENABLE_ANALYTICS || env.ENABLE_SESSION_REPLAY);

export async function analyticsConsent(user: SessionUser): Promise<AnalyticsConsent | null> {
  return readConsent((await cookies()).get(ANALYTICS_CONSENT_COOKIE)?.value, user.id);
}
