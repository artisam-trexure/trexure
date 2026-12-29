import "server-only";
import { env } from "../env";
import { logger } from "../log";

/**
 * Privacy-safe product analytics (#291).
 *
 * Events are sent from the server, never from the browser: no PostHog script
 * loads, the CSP stays `connect-src 'self'`, and nothing from the page (URLs,
 * claim/activation tokens, form fields, DOM text) can leak into an event.
 *
 * What an event carries (#291 scope 3: identify by user, group by tenant):
 *   - `distinct_id` = `user:<userId>` when a signed-in user (or an activating
 *     employee) acted, else `tenant:<tenantId>` (API-key calls, recipient claims).
 *   - `$groups.tenant` = the tenant id on every event, so funnels can be read
 *     per person or per workspace. Ids are internal cuids.
 *   - only allowlisted, short enum-like properties (`sanitizeProperties`).
 * Never: emails, names, wallet addresses, amounts, currencies, tokens, IPs.
 *
 * Off unless ENABLE_ANALYTICS=true and POSTHOG_KEY is set. Tracking never
 * throws and never delays the request it describes.
 */

export const ANALYTICS_EVENTS = [
  "signup_completed",
  "teammate_invited",
  "employee_added",
  "treasury_deposited",
  "payroll_run_created",
  "payroll_run_approved",
  "payroll_run_executed",
  "payment_created",
  "receipt_downloaded",
  "disclosure_link_created",
  "portal_activated",
  "claim_completed",
] as const;

export type AnalyticsEvent = (typeof ANALYTICS_EVENTS)[number];

/** Property keys an event may carry. Anything else is dropped. */
export const ALLOWED_PROPERTIES = ["source", "rail", "role", "method"] as const;
type AllowedProperty = (typeof ALLOWED_PROPERTIES)[number];
export type AnalyticsProperties = Partial<Record<AllowedProperty, string>>;

// Short lowercase identifiers only (e.g. "api", "pool", "wallet"): rules out
// amounts ("1200.00"), addresses (G…, 56 chars), emails ("@") and free text.
const SAFE_VALUE = /^[a-z][a-z0-9_-]{0,23}$/;

export function sanitizeProperties(input: Record<string, unknown> = {}): AnalyticsProperties {
  const out: AnalyticsProperties = {};
  for (const key of ALLOWED_PROPERTIES) {
    const value = input[key];
    if (typeof value === "string" && SAFE_VALUE.test(value)) out[key] = value;
  }
  return out;
}

/** Who an event is about: always the tenant, plus the acting user when there is one. */
export type AnalyticsActor = { tenantId: string; userId?: string | null };

export function buildCapturePayload(
  apiKey: string,
  event: AnalyticsEvent,
  actor: AnalyticsActor,
  properties?: Record<string, unknown>,
  now: Date = new Date(),
) {
  return {
    api_key: apiKey,
    event,
    distinct_id: actor.userId ? `user:${actor.userId}` : `tenant:${actor.tenantId}`,
    timestamp: now.toISOString(),
    properties: {
      ...sanitizeProperties(properties),
      $groups: { tenant: actor.tenantId },
      $lib: "trexure-server",
      // Never let PostHog attach the server's IP as a location.
      $ip: null,
      $geoip_disable: true,
    },
  };
}

/** Where PostHog stores the data, in words, or null for a host that is not one of its two clouds. */
export function storageLocation(host: string): string | null {
  const { hostname } = new URL(host);
  if (/^eu(\.i)?\.posthog\.com$/.test(hostname)) return "the European Union";
  if (/^(us|app)(\.i)?\.posthog\.com$/.test(hostname)) return "the United States";
  return null;
}

let warnedMissingKey = false;

/** Record a product event. Fire-and-forget: never throws, never awaited by callers. */
export function track(event: AnalyticsEvent, actor: AnalyticsActor, properties?: Record<string, unknown>): void {
  if (!env.ENABLE_ANALYTICS) return;
  // Someone who objected (#327): nothing is recorded about them, nor about a workspace that did.
  if (env.ANALYTICS_EXCLUDED_IDS.some((id) => id === actor.userId || id === actor.tenantId)) return;
  if (!env.POSTHOG_KEY) {
    if (!warnedMissingKey) {
      warnedMissingKey = true;
      logger.warn("ENABLE_ANALYTICS is true but POSTHOG_KEY is not set; analytics disabled");
    }
    return;
  }
  const key = env.POSTHOG_KEY;
  // Everything, including building the request, runs inside the promise chain so
  // a synchronous throw (bad host, a stubbed or missing fetch) is logged, never
  // thrown into the request it describes.
  void Promise.resolve()
    .then(() =>
      fetch(new URL("/capture/", env.POSTHOG_HOST).toString(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(buildCapturePayload(key, event, actor, properties)),
        signal: AbortSignal.timeout(3000),
      }),
    )
    .then((res) => {
      if (!res.ok) logger.warn({ event, status: res.status }, "analytics capture rejected");
    })
    .catch((err: unknown) => {
      logger.warn({ event, err: err instanceof Error ? err.message : String(err) }, "analytics capture failed");
    });
}

