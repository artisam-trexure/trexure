import { describe, it, expect, vi, beforeEach } from "vitest";
import { AppError } from "@/lib/http/problem";

const h = vi.hoisted(() => ({
  runSpp: vi.fn(),
  sppNotes: vi.fn(),
  getTransaction: vi.fn(),
  getLedgerEntries: vi.fn(),
  redisSet: vi.fn(),
  redisEval: vi.fn(),
}));
vi.mock("@/lib/spp/cli", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/spp/cli")>()),
  runSpp: h.runSpp,
  sppNotes: h.sppNotes,
}));
vi.mock("@/lib/queue", () => ({ redisConnection: { set: h.redisSet, eval: h.redisEval } }));
vi.mock("@/lib/log", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/env", () => ({
  env: {
    STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
    SPP_ACCOUNT_ALIAS: "trexure-op",
    SPP_POOL_CONTRACT_ID: "CPOOL",
    SPP_REGISTRY_CONTRACT_ID: "CBLPKFROCJVAD33GEYNIJJSTHTBGEXQSWIUMUJZ3BRB4AO5A7RY5Z7EA",
  },
}));
vi.mock("@stellar/stellar-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@stellar/stellar-sdk")>()),
  rpc: {
    Server: class { getTransaction = h.getTransaction; getLedgerEntries = h.getLedgerEntries; },
    Api: { GetTransactionStatus: { SUCCESS: "SUCCESS", FAILED: "FAILED", NOT_FOUND: "NOT_FOUND" } },
  },
}));

import { sppDeposit, sppWithdraw, sppTransfer, sppIsRegistered, pickDepositNote, _internal } from "@/lib/spp/rail";

const TX = "5660312538caa076a10b5cca3691cf85bdb3d141ed20c7283740628a855a79dc";
const note = (commitment: string, ledger: number) => ({
  commitment, pool_contract_id: "CPOOL", pool_link: "", asset: "XLM", amount: "1 XLM", spent: false, leaf_index: 1, created_at_ledger: ledger, ledger_link: "",
});

beforeEach(() => {
  vi.clearAllMocks();
  h.redisSet.mockResolvedValue("OK");
  h.redisEval.mockResolvedValue(1);
  h.getTransaction.mockResolvedValue({ status: "SUCCESS", ledger: 4618400 });
});

describe("sppDeposit (#268)", () => {
  it("runs `spp deposit <pool> <amount>` as the operator and returns tx, ledger and the NEW note's commitment", async () => {
    h.sppNotes
      .mockResolvedValueOnce({ notes: [note("0xold", 100)] })
      .mockResolvedValueOnce({ notes: [note("0xnew", 4618400), note("0xold", 100)] });
    h.runSpp.mockResolvedValue([{ txHash: TX }]); // real CLI shape (fixtures/deposit.json)

    const r = await sppDeposit("1");
    expect(h.runSpp).toHaveBeenCalledWith(["deposit", "CPOOL", "1"], { account: "trexure-op" });
    expect(r).toEqual({ txHash: TX, ledger: 4618400, commitment: "0xnew", explorerUrl: expect.stringContaining(TX) });
  });

  it("still returns the confirmed deposit (commitment null, logged) when the new note cannot be identified — the money moved", async () => {
    h.sppNotes.mockResolvedValue({ notes: [note("0xold", 100)] });
    h.runSpp.mockResolvedValue([{ txHash: TX }]);
    const r = await sppDeposit("1");
    expect(r.txHash).toBe(TX);
    expect(r.commitment).toBeNull();
  });

  it("still returns the confirmed deposit when the post-deposit notes lookup itself throws", async () => {
    h.sppNotes.mockResolvedValueOnce({ notes: [] }).mockRejectedValueOnce(new Error("RPC_SYNC_GAP"));
    h.runSpp.mockResolvedValue([{ txHash: TX }]);
    await expect(sppDeposit("1")).resolves.toMatchObject({ txHash: TX, commitment: null });
  });

  it("rejects a result without a well-formed tx hash", async () => {
    h.sppNotes.mockResolvedValue({ notes: [] });
    h.runSpp.mockResolvedValue([{}]);
    await expect(sppDeposit("1")).rejects.toBeInstanceOf(AppError);
  });

  it("pickDepositNote prefers the ledger match and tolerates a single unmatched new note", () => {
    const a = note("0xa", 10), b = note("0xb", 20);
    expect(pickDepositNote([a, b], 20)).toBe(b);
    expect(pickDepositNote([a], 99)).toBe(a);
    expect(pickDepositNote([a, b], 99)).toBeUndefined();
  });
});

describe("sppWithdraw (#268)", () => {
  it("runs `spp withdraw <pool> <amount> --to <G…>` and returns tx + ledger", async () => {
    h.runSpp.mockResolvedValue([{ txHash: TX }]);
    const r = await sppWithdraw({ amountXlm: "0.5", recipient: "GBOB" });
    expect(h.runSpp).toHaveBeenCalledWith(["withdraw", "CPOOL", "0.5", "--to", "GBOB"], { account: "trexure-op" });
    expect(r.txHash).toBe(TX);
    expect(r.ledger).toBe(4618400);
  });

  it("never fails a withdraw the CLI already confirmed because of the ledger lookup (RPC error → ledger 0)", async () => {
    h.runSpp.mockResolvedValue([{ txHash: TX }]);
    h.getTransaction.mockRejectedValue(new Error("ECONNRESET"));
    await expect(sppWithdraw({ amountXlm: "0.5", recipient: "GBOB" })).resolves.toMatchObject({ txHash: TX, ledger: 0 });
    h.getTransaction.mockResolvedValue({ status: "FAILED" });
    await expect(sppWithdraw({ amountXlm: "0.5", recipient: "GBOB" })).resolves.toMatchObject({ txHash: TX, ledger: 0 });
  });

  it("propagates the CLI's outcome-unknown error untouched (callers must not roll back)", async () => {
    const { SppOutcomeUnknownError } = await import("@/lib/spp/cli");
    h.runSpp.mockRejectedValue(new SppOutcomeUnknownError("timed out", TX));
    await expect(sppWithdraw({ amountXlm: "0.5", recipient: "GBOB" })).rejects.toBeInstanceOf(SppOutcomeUnknownError);
  });
});

describe("sppTransfer / sppIsRegistered (#269)", () => {
  const BOB = "GD6NAZNEH2R2YHLNRFYVEQA3JVH6QYRE5G7UOECFKWAWRGQ5CKS4JJIL";

  it("runs `spp transfer <pool> <amount> --to <G…>` under the operator lock", async () => {
    h.runSpp.mockResolvedValue([{ txHash: TX }]);
    const r = await sppTransfer({ amountXlm: "0.5", recipient: BOB });
    expect(h.runSpp).toHaveBeenCalledWith(["transfer", "CPOOL", "0.5", "--to", BOB], { account: "trexure-op" });
    expect(r.txHash).toBe(TX);
    expect(h.redisSet).toHaveBeenCalledTimes(1);
  });

  it("reads the registry's persistent Registration(Address) entry: present → registered, absent → not", async () => {
    h.getLedgerEntries.mockResolvedValueOnce({ entries: [{}] }).mockResolvedValueOnce({ entries: [] });
    expect(await sppIsRegistered(BOB)).toBe(true);
    expect(await sppIsRegistered(BOB)).toBe(false);
    const key = h.getLedgerEntries.mock.calls[0]?.[0];
    expect(key.switch().name).toBe("contractData");
    expect(key.contractData().durability().name).toBe("persistent");
  });

  it("propagates an RPC failure (callers fall back to withdraw)", async () => {
    h.getLedgerEntries.mockRejectedValue(new Error("ECONNRESET"));
    await expect(sppIsRegistered(BOB)).rejects.toThrow("ECONNRESET");
  });
});

describe("operator lock", () => {
  it("serialises concurrent operations in-process and takes/releases the Redis lock per operation", async () => {
    const order: string[] = [];
    const slow = _internal.withOperatorLock(async () => { await new Promise((r) => setTimeout(r, 30)); order.push("a"); });
    const fast = _internal.withOperatorLock(async () => { order.push("b"); });
    await Promise.all([slow, fast]);
    expect(order).toEqual(["a", "b"]);
    expect(h.redisSet).toHaveBeenCalledTimes(2);
    expect(h.redisSet.mock.calls[0]?.[0]).toBe("spp:op:trexure-op");
    expect(h.redisSet.mock.calls[0]?.slice(2)).toEqual(["PX", 180_000, "NX"]);
    expect(h.redisEval).toHaveBeenCalledTimes(2);
  });

  it("waits for a Redis lock held by another process, then proceeds", async () => {
    h.redisSet.mockResolvedValueOnce(null).mockResolvedValueOnce("OK");
    const r = await _internal.withOperatorLock(async () => "done");
    expect(r).toBe("done");
    expect(h.redisSet).toHaveBeenCalledTimes(2);
  });

  it("releases the in-process mutex even when the operation throws", async () => {
    await expect(_internal.withOperatorLock(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(await _internal.withOperatorLock(async () => "next")).toBe("next");
  });
});
