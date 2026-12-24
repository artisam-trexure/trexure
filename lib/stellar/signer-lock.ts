import "server-only";

import { randomUUID } from "node:crypto";
import { AppError } from "../http/problem";
import { logger } from "../log";

/**
 * One transaction at a time per signing account, across every process.
 *
 * Every workspace's payments are signed by the same platform account, and
 * Stellar takes one waiting transaction per account: a second one built on the
 * same sequence number is turned away. The lock lives in Redis because `web`
 * and `worker` are separate processes.
 */
const WAIT_MS = 60_000;
/**
 * Renewed while the work runs, so it only runs out when the holder crashed.
 * By then (at least 90 s later) the holder's last transaction, valid for 60 s,
 * can no longer be applied.
 */
const TTL_MS = 120_000;
const RENEW_MS = 30_000;
const RETRY_MS = 250;

const RENEW = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("pexpire", KEYS[1], ARGV[2]) end return 0`;
const RELEASE = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) end return 0`;

/** The signing account stayed busy; nothing was sent. */
export class SignerBusyError extends AppError {
  constructor() {
    super(503, "Network busy", "Many payments are being sent right now. Nothing was sent. Please try again in a minute.");
    this.name = "SignerBusyError";
  }
}

export async function withSignerLock<T>(
  publicKey: string,
  fn: () => Promise<T>,
  opts: { waitMs?: number; retryMs?: number } = {},
): Promise<T> {
  const { redisConnection: redis } = await import("../queue");
  const key = `stellar:signer:${publicKey}`;
  const token = randomUUID();
  const giveUpAt = Date.now() + (opts.waitMs ?? WAIT_MS);
  while ((await redis.set(key, token, "PX", TTL_MS, "NX")) !== "OK") {
    if (Date.now() >= giveUpAt) throw new SignerBusyError();
    await new Promise((r) => setTimeout(r, opts.retryMs ?? RETRY_MS));
  }
  const renewal = setInterval(() => {
    redis.eval(RENEW, 1, key, token, TTL_MS).catch((err: unknown) => {
      logger.warn({ err }, "could not renew the signer lock");
    });
  }, RENEW_MS);
  try {
    return await fn();
  } finally {
    clearInterval(renewal);
    // Only our own lock: after a TTL expiry someone else may hold it.
    await redis.eval(RELEASE, 1, key, token).catch((err: unknown) => {
      logger.warn({ err }, "could not release the signer lock; it expires by itself");
    });
  }
}
