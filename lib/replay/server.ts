import "server-only";
import { cookies } from "next/headers";
import { env } from "@/lib/env";
import type { SessionUser } from "@/lib/auth/session";
import { REPLAY_CONSENT_COOKIE, readConsent, type ReplayConsent } from "./consent";

/** PostHog's public project key when session replay is on (#327), else null. */
export const replayToken = (): string | null =>
  env.ENABLE_SESSION_REPLAY ? (env.POSTHOG_KEY ?? null) : null;

export async function replayConsent(user: SessionUser): Promise<ReplayConsent | null> {
  return readConsent((await cookies()).get(REPLAY_CONSENT_COOKIE)?.value, user.id);
}
