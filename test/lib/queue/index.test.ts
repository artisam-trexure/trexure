import { describe, it, expect, vi } from "vitest";

const scheduler = vi.hoisted(() => ({
  getJobSchedulers: vi.fn(),
  removeJobScheduler: vi.fn(),
  upsertJobScheduler: vi.fn(),
}));

// Mock ioredis + bullmq so the test never opens a real connection.
vi.mock("ioredis", () => {
  const Redis = vi.fn().mockImplementation(function (url: string) { return { __url: url, options: {} }; });
  return { default: Redis, Redis };
});
vi.mock("bullmq", () => ({
  Queue: vi.fn().mockImplementation(function (name: string, opts: unknown) { return { name, opts, ...scheduler }; }),
}));
vi.mock("../../../lib/env", () => ({ env: { REDIS_URL: "redis://localhost:6379" } }));

describe("lib/queue", () => {
  it("exposes the frozen QUEUE name constants", async () => {
    const { QUEUE } = await import("../../../lib/queue");
    expect(QUEUE.WATCH_ONCHAIN).toBe("watch-onchain");
    expect(QUEUE.RECONCILE).toBe("reconcile");
  });

  it("creates one Queue per job type bound to the redis connection", async () => {
    const { watchOnchainQueue, reconcileQueue, redisConnection } = await import("../../../lib/queue");
    expect(watchOnchainQueue.name).toBe("watch-onchain");
    expect(reconcileQueue.name).toBe("reconcile");
    expect(redisConnection).toBeDefined();
  });

  it("retries watch-onchain as often as the job counts to before it gives up", async () => {
    const { watchOnchainQueue } = await import("../../../lib/queue");
    const { MAX_WATCH_ATTEMPTS } = await import("../../../lib/queue/watch-attempts");
    expect((watchOnchainQueue as unknown as { opts: { defaultJobOptions: unknown } }).opts.defaultJobOptions).toMatchObject({
      attempts: MAX_WATCH_ATTEMPTS, backoff: { type: "custom" },
    });
  });

  it("schedules one SPP reconcile pass and drops the one BullMQ 5 left behind", async () => {
    const { scheduleSppReconcile } = await import("../../../lib/queue");
    scheduler.getJobSchedulers.mockResolvedValue([{ key: "db9b05067b9e" }, { key: "spp-reconcile-unknown" }]);
    await scheduleSppReconcile();
    expect(scheduler.removeJobScheduler.mock.calls).toEqual([["db9b05067b9e"]]);
    expect(scheduler.upsertJobScheduler).toHaveBeenCalledExactlyOnceWith(
      "spp-reconcile-unknown",
      { every: 5 * 60 * 1000 },
      { name: "pass" },
    );
  });

  it("schedules the pass over unconfirmed wallet claims", async () => {
    const { scheduleClaimReconcile } = await import("../../../lib/queue");
    scheduler.upsertJobScheduler.mockClear();
    await scheduleClaimReconcile();
    expect(scheduler.upsertJobScheduler).toHaveBeenCalledExactlyOnceWith(
      "claim-reconcile",
      { every: 5 * 60 * 1000 },
      { name: "pass" },
    );
  });
});
