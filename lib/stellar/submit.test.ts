import { beforeEach, describe, expect, it, vi } from "vitest";
import { Account, Asset, Keypair, Operation, xdr, type rpc, type Transaction } from "@stellar/stellar-sdk";

vi.mock("@/lib/log", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
const redis = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    store,
    set: vi.fn(async (k: string, v: string) => (store.has(k) ? null : (store.set(k, v), "OK"))),
    eval: vi.fn(async (lua: string, _n: number, k: string, token: string, _ttl?: number) => {
      if (store.get(k) !== token) return 0;
      if (lua.includes('"del"')) store.delete(k);
      return 1;
    }),
  };
});
vi.mock("../queue", () => ({ redisConnection: redis }));

import { SignerBusyError, withSignerLock } from "./signer-lock";
import { submitContractCall, TransactionNotAppliedError, TransactionOutcomeUnknownError } from "./submit";

const keypair = Keypair.random();
const operation = Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: "1" });
const badSeq = {
  status: "ERROR",
  errorResult: new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString("0"),
    result: xdr.TransactionResultResult.txBadSeq(),
    ext: new xdr.TransactionResultExt(0),
  }),
};

/** One account on a network that, like Stellar, takes a single waiting transaction per account. */
function network() {
  let sequence = 41n;
  let waiting: { hash: string; polls: number } | null = null;
  const applied = new Map<string, number>();
  const now = () => Math.floor(Date.now() / 1000);
  const server = {
    getAccount: vi.fn(async (id: string) => new Account(id, String(sequence))),
    prepareTransaction: vi.fn(async (tx: unknown) => tx),
    sendTransaction: vi.fn(async (tx: Transaction): Promise<unknown> => {
      const hash = tx.hash().toString("hex");
      if (waiting?.hash === hash) return { status: "DUPLICATE", hash };
      if (waiting) return { status: "TRY_AGAIN_LATER", hash };
      if (BigInt(tx.sequence) !== sequence + 1n) return { ...badSeq, hash };
      waiting = { hash, polls: 0 };
      return { status: "PENDING", hash };
    }),
    getTransaction: vi.fn(async (hash: string): Promise<unknown> => {
      if (waiting?.hash === hash && ++waiting.polls >= 2) {
        sequence++;
        applied.set(hash, 1000 + applied.size);
        waiting = null;
      }
      const ledger = applied.get(hash);
      return ledger ? { status: "SUCCESS", ledger } : { status: "NOT_FOUND", latestLedgerCloseTime: now() };
    }),
  };
  return { server, applied };
}
const submit = (server: unknown) =>
  submitContractCall({ server: server as rpc.Server, keypair, operation, label: "test call", pollMs: 1 });

beforeEach(() => {
  redis.store.clear();
  vi.clearAllMocks();
});

describe("submitContractCall", () => {
  it("applies every one of several simultaneous submissions", async () => {
    const { server, applied } = network();
    const results = await Promise.all([1, 2, 3, 4].map(() => submit(server)));
    expect(new Set(results.map((r) => r.txHash)).size).toBe(4);
    expect(results.every((r) => r.ledger > 0)).toBe(true);
    expect(applied.size).toBe(4);
    expect(redis.store.size).toBe(0);
  });

  it("sends the same transaction again when the network says to try later", async () => {
    const { server } = network();
    server.sendTransaction.mockImplementationOnce(async (tx) => ({ status: "TRY_AGAIN_LATER", hash: tx.hash().toString("hex") }));
    await expect(submit(server)).resolves.toMatchObject({ ledger: 1000 });
    const [first, second] = server.sendTransaction.mock.calls.map(([tx]) => tx.hash().toString("hex"));
    expect(second).toBe(first);
  });

  it("rebuilds with a fresh sequence number when it was stale, but not forever", async () => {
    const { server } = network();
    server.sendTransaction.mockResolvedValueOnce(badSeq);
    await expect(submit(server)).resolves.toMatchObject({ ledger: 1000 });
    expect(server.getAccount).toHaveBeenCalledTimes(2);

    const stale = network();
    stale.server.sendTransaction.mockResolvedValue(badSeq);
    await expect(submit(stale.server)).rejects.toThrow(/submission rejected \(txBadSeq\)/);
    expect(stale.server.sendTransaction).toHaveBeenCalledTimes(3);
  });

  it("looks the transaction up when the submission got no answer", async () => {
    const { server } = network();
    const real = server.sendTransaction.getMockImplementation()!;
    server.sendTransaction.mockImplementationOnce(async (tx) => { await real(tx); throw new Error("socket hang up"); });
    await expect(submit(server)).resolves.toMatchObject({ ledger: 1000 });
    expect(server.sendTransaction).toHaveBeenCalledOnce();
  });

  it("throws when the transaction failed on-chain, and frees the account", async () => {
    const { server } = network();
    server.getTransaction.mockResolvedValueOnce({ status: "FAILED" });
    await expect(submit(server)).rejects.toThrow(/failed on-chain/);
    expect(redis.store.size).toBe(0);
  });

  it("never reports an expired transaction as sent", async () => {
    const { server } = network();
    server.getTransaction.mockResolvedValue({ status: "NOT_FOUND", latestLedgerCloseTime: Math.floor(Date.now() / 1000) + 61 });
    await expect(submit(server)).rejects.toBeInstanceOf(TransactionNotAppliedError);
  });

  it("says the result is unknown, with the hash, when the RPC cannot tell", async () => {
    vi.useFakeTimers();
    try {
      const { server } = network();
      server.getTransaction.mockRejectedValue(new Error("RPC down"));
      const pending = submit(server).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(80_000);
      const err = await pending;
      expect(err).toBeInstanceOf(TransactionOutcomeUnknownError);
      expect((err as TransactionOutcomeUnknownError).txHash).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes a simulation error on unchanged and sends nothing", async () => {
    const { server } = network();
    const err = new Error("HostError: Error(Contract, #1)");
    server.prepareTransaction.mockRejectedValueOnce(err);
    await expect(submit(server)).rejects.toBe(err);
    expect(server.sendTransaction).not.toHaveBeenCalled();
  });
});

describe("withSignerLock", () => {
  it("gives up with a 503 when the account stays busy, without running the work", async () => {
    redis.store.set("stellar:signer:GBUSY", "someone-else");
    const work = vi.fn();
    await expect(withSignerLock("GBUSY", work, { waitMs: 5, retryMs: 1 })).rejects.toBeInstanceOf(SignerBusyError);
    expect(work).not.toHaveBeenCalled();
    expect(redis.store.get("stellar:signer:GBUSY")).toBe("someone-else");
  });

  it("renews the lock while the work runs, and stops afterwards", async () => {
    vi.useFakeTimers();
    try {
      const renewals = () => redis.eval.mock.calls.filter(([lua]) => lua.includes("pexpire"));
      const work = withSignerLock("GLONG", () => new Promise((r) => setTimeout(r, 200_000)));
      await vi.advanceTimersByTimeAsync(200_000);
      await work;
      expect(renewals()).toHaveLength(6);
      expect(renewals()[0]!.slice(2)).toEqual(["stellar:signer:GLONG", expect.any(String), 120_000]);
      expect(redis.store.size).toBe(0);
      await vi.advanceTimersByTimeAsync(200_000);
      expect(renewals()).toHaveLength(6);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not release a lock that has passed to someone else", async () => {
    await withSignerLock("G1", async () => { redis.store.set("stellar:signer:G1", "next-holder"); });
    expect(redis.store.get("stellar:signer:G1")).toBe("next-holder");
  });
});
