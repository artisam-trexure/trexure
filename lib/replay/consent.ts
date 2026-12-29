/**
 * The choice about session replay (#327), kept in a cookie so that the server can
 * check it too. It names the user: on a shared browser, one person's yes is not
 * another's. Shared by the browser and the server: no server imports.
 */
export const REPLAY_CONSENT_COOKIE = "trexure_replay_consent";
export type ReplayConsent = "accepted" | "declined";

const MAX_AGE_SEC = 180 * 24 * 3600;

export function readConsent(cookie: string | undefined, userId: string): ReplayConsent | null {
  const [choice, user] = (cookie ?? "").split(".");
  return user === userId && (choice === "accepted" || choice === "declined") ? choice : null;
}

export const consentCookie = (choice: ReplayConsent, userId: string): string =>
  `${REPLAY_CONSENT_COOKIE}=${choice}.${userId}; Path=/; Max-Age=${MAX_AGE_SEC}; SameSite=Lax; Secure`;
