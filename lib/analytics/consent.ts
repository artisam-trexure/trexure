/**
 * The choice about product analytics (#343): the server-side events and session
 * replay. Kept in a cookie so that the server can check it too. It names the user:
 * on a shared browser, one person's yes is not another's. Shared by the browser and
 * the server: no server imports.
 */
export const ANALYTICS_CONSENT_COOKIE = "trexure_analytics_consent";
export type AnalyticsConsent = "accepted" | "declined";

const MAX_AGE_SEC = 180 * 24 * 3600;

export function readConsent(cookie: string | undefined, userId: string): AnalyticsConsent | null {
  const [choice, user] = (cookie ?? "").split(".");
  return user === userId && (choice === "accepted" || choice === "declined") ? choice : null;
}

/** The same choice, read from a request's Cookie header. */
export function consentFromHeader(header: string | null, userId: string): AnalyticsConsent | null {
  const prefix = `${ANALYTICS_CONSENT_COOKIE}=`;
  const cookie = (header ?? "").split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix));
  return readConsent(cookie?.slice(prefix.length), userId);
}

export const consentCookie = (choice: AnalyticsConsent, userId: string): string =>
  `${ANALYTICS_CONSENT_COOKIE}=${choice}.${userId}; Path=/; Max-Age=${MAX_AGE_SEC}; SameSite=Lax; Secure`;
