import { describe, it, expect, vi, beforeEach } from "vitest";

// Hermetic in-memory ioredis fake (fixed-window: INCR + EXPIRE + TTL).
vi.mock("ioredis", () => {
  class FakeRedis {
    private store = new Map<string, { count: number; expireAt: number }>();
    constructor(_url?: string, _opts?: unknown) {}
    async incr(key: string): Promise<number> {
      const now = Date.now();
      const e = this.store.get(key);
      if (!e || e.expireAt <= now) {
        this.store.set(key, { count: 1, expireAt: Number.POSITIVE_INFINITY });
        return 1;
      }
      e.count += 1;
      return e.count;
    }
    async get(key: string): Promise<string | null> {
      const e = this.store.get(key);
      return e && e.expireAt > Date.now() ? String(e.count) : null;
    }
    async decr(key: string): Promise<number> {
      const e = this.store.get(key) ?? { count: 0, expireAt: Number.POSITIVE_INFINITY };
      this.store.set(key, e);
      e.count -= 1;
      return e.count;
    }
    async del(key: string): Promise<number> {
      return this.store.delete(key) ? 1 : 0;
    }
    async expire(key: string, seconds: number): Promise<number> {
      const e = this.store.get(key);
      if (!e) return 0;
      e.expireAt = Date.now() + seconds * 1000;
      return 1;
    }
    async ttl(key: string): Promise<number> {
      const e = this.store.get(key);
      if (!e || e.expireAt === Number.POSITIVE_INFINITY) return -1;
      return Math.ceil((e.expireAt - Date.now()) / 1000);
    }
  }
  return { default: FakeRedis };
});

vi.mock("@/lib/env", () => ({ env: { REDIS_URL: "redis://localhost:6379" } }));

import { rateLimit, rateLimitWait, refundRateLimit, waitText } from "@/lib/auth/rate-limit";

describe("rateLimit", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("allows requests up to the limit then blocks", async () => {
    const key = `t:${Math.random()}`;
    const opts = { limit: 3, windowSec: 60 };
    expect((await rateLimit(key, opts)).allowed).toBe(true);
    expect((await rateLimit(key, opts)).allowed).toBe(true);
    expect((await rateLimit(key, opts)).allowed).toBe(true);
    const blocked = await rateLimit(key, opts);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
  });

  it("scopes counters by key", async () => {
    const opts = { limit: 1, windowSec: 60 };
    expect((await rateLimit("k:a", opts)).allowed).toBe(true);
    expect((await rateLimit("k:b", opts)).allowed).toBe(true);
  });

  it("reports the wait without counting an attempt", async () => {
    const opts = { limit: 1, windowSec: 60 };
    expect(await rateLimitWait("k:wait", opts)).toBe(0);
    expect((await rateLimit("k:wait", opts)).allowed).toBe(true);
    expect(await rateLimitWait("k:wait", opts)).toBe(60);
  });

  it("gives an attempt back after a refund, and ignores a refund with nothing to give back", async () => {
    const opts = { limit: 1, windowSec: 60 };
    await refundRateLimit("k:refund");
    expect((await rateLimit("k:refund", opts)).allowed).toBe(true);
    await refundRateLimit("k:refund");
    expect((await rateLimit("k:refund", opts)).allowed).toBe(true);
    expect((await rateLimit("k:refund", opts)).allowed).toBe(false);
  });
});

describe("waitText", () => {
  it.each([[1, "1 minute"], [60, "1 minute"], [61, "2 minutes"], [2520, "42 minutes"], [3600, "1 hour"]])(
    "%i seconds is %s",
    (sec, text) => expect(waitText(sec)).toBe(text),
  );
});
