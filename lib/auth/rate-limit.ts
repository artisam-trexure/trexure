import "server-only";
import Redis from "ioredis";
import { env } from "@/lib/env";

// Single shared connection for rate-limit counters (login/webhook/api-key gates).
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null, lazyConnect: false });

export async function rateLimit(
  key: string,
  opts: { limit: number; windowSec: number },
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  const redisKey = `ratelimit:${key}`;
  const count = await redis.incr(redisKey);
  if (count === 1) {
    // First hit in this window — start the expiry clock.
    await redis.expire(redisKey, opts.windowSec);
  }
  if (count > opts.limit) {
    const ttl = await redis.ttl(redisKey);
    return { allowed: false, retryAfterSec: ttl > 0 ? ttl : opts.windowSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

/** Give back one attempt counted by `rateLimit`, for an outcome that should not use one up. */
export async function refundRateLimit(key: string): Promise<void> {
  const redisKey = `ratelimit:${key}`;
  // If the window expired in the meantime, DECR creates a key at -1, which
  // would allow one extra attempt in the next window. Remove it.
  if ((await redis.decr(redisKey)) < 0) await redis.del(redisKey);
}

/** Seconds until `rateLimit` allows this key again, or 0 if it would now. Does not count an attempt. */
export async function rateLimitWait(key: string, opts: { limit: number; windowSec: number }): Promise<number> {
  const redisKey = `ratelimit:${key}`;
  if (Number(await redis.get(redisKey)) < opts.limit) return 0;
  const ttl = await redis.ttl(redisKey);
  return ttl > 0 ? ttl : opts.windowSec;
}

/** A wait in words, rounded up so that nobody is told to come back too early. */
export function waitText(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  if (minutes === 60) return "1 hour";
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

/**
 * Enforce a rate limit for an expensive authenticated endpoint (#143). Returns a
 * 429 `problem+json` Response (with `Retry-After`) when over the limit, or null
 * to proceed. Call AFTER auth so `key` is scoped to the caller's tenant/user.
 */
export async function enforceRateLimit(
  key: string,
  opts: { limit: number; windowSec: number },
): Promise<Response | null> {
  const rl = await rateLimit(key, opts);
  if (rl.allowed) return null;
  return new Response(
    JSON.stringify({
      type: "about:blank",
      title: "Too Many Requests",
      status: 429,
      detail: "Rate limit exceeded for this endpoint. Retry shortly.",
    }),
    { status: 429, headers: { "content-type": "application/problem+json", "retry-after": String(rl.retryAfterSec) } },
  );
}
