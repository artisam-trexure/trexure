import { describe, it, expect, vi, beforeEach } from "vitest";

// --- Mock @stellar/stellar-sdk so no network/testnet call happens ---
const sendTransaction = vi.fn();
const getTransaction = vi.fn();
const getEvents = vi.fn();
const getAccount = vi.fn();
const getHealth = vi.fn();
const prepareTransaction = vi.fn(async (tx: unknown) => tx);
const addMemo = vi.fn();
const contractCall = vi.fn((..._args: unknown[]) => ({ _op: "invoke" }));

vi.mock("@stellar/stellar-sdk", () => {
  class FakeKeypair {
    static fromSecret() { return new FakeKeypair(); }
    publicKey() { return "GSOURCEPUBLICKEY"; }
    sign() {}
  }
  class FakeContract {
    constructor(public id: string) {}
    call(...a: unknown[]) { return contractCall(...a); }
  }
  class FakeAddress {
    constructor(public addr: string) {}
    toScVal() { return { _address: this.addr }; }
  }
  class FakeTransactionBuilder {
    addOperation() { return this; }
    addMemo(...a: unknown[]) { addMemo(...a); return this; }
    setTimeout() { return this; }
    build() { return { sign: vi.fn(), hash: () => Buffer.from("deadbeef") }; }
  }
  return {
    rpc: {
      Server: vi.fn().mockImplementation(function () {
        return { getAccount, prepareTransaction, sendTransaction, getTransaction, getEvents, getHealth };
      }),
      Api: { GetTransactionStatus: { SUCCESS: "SUCCESS" } },
    },
    Keypair: FakeKeypair,
    Contract: FakeContract,
    Address: FakeAddress,
    TransactionBuilder: vi.fn().mockImplementation(function () { return new FakeTransactionBuilder(); }),
    Networks: { TESTNET: "Test SDF Network ; September 2015" },
    Memo: { text: (t: string) => ({ _memo: t }) },
    BASE_FEE: "100",
    nativeToScVal: (v: unknown) => ({ _scval: v, toXDR: () => `xdr(${String(v)})` }),
    scValToNative: (v: unknown) =>
      typeof v === "object" && v !== null && "_scval" in v
        ? (v as { _scval: unknown })._scval
        : v,
  };
});

vi.mock("../../../lib/env", () => ({
  env: {
    STELLAR_NETWORK: "testnet",
    STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
    STELLAR_HORIZON_URL: "https://horizon-testnet.stellar.org",
    STELLAR_SOURCE_SECRET: "SXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
    ZK_CONTRACT_ID: "CCONTRACTID",
  },
}));
// The lock itself is covered in lib/stellar/submit.test.ts.
vi.mock("../../../lib/stellar/signer-lock", () => ({ withSignerLock: (_key: string, fn: () => unknown) => fn() }));
vi.mock("../../../lib/log", () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));

beforeEach(() => {
  vi.clearAllMocks();
  getAccount.mockResolvedValue({ accountId: () => "GSOURCEPUBLICKEY", sequenceNumber: () => "1" });
  sendTransaction.mockResolvedValue({ status: "PENDING", hash: "abc123" });
  getTransaction.mockResolvedValue({ status: "SUCCESS", ledger: 555, txHash: "abc123" });
});

describe("buildAndSubmitPrivatePayment", () => {
  it("builds, server-signs and submits a Soroban tx and returns {txHash, ledger, contractId}", async () => {
    const { buildAndSubmitPrivatePayment } = await import("../../../lib/stellar/client");
    const res = await buildAndSubmitPrivatePayment({
      intentId: "intent_1", amount: "2500.00", sourceAsset: "USDC", commitment: "0x" + "c".repeat(64),
    });
    expect(res.txHash).toBe("abc123");
    expect(res.ledger).toBe(555);
    expect(res.contractId).toBe("CCONTRACTID");
    expect(sendTransaction).toHaveBeenCalledOnce();
  });

  it("passes the operator account as the sender, first argument (#285)", async () => {
    const { buildAndSubmitPrivatePayment } = await import("../../../lib/stellar/client");
    await buildAndSubmitPrivatePayment({
      intentId: "intent_1", amount: "2500.00", sourceAsset: "USDC", commitment: "0xc0ffee",
    });
    expect(contractCall).toHaveBeenCalledOnce();
    const [fn, sender, intent, amount, asset, commitment] = contractCall.mock.calls[0]!;
    expect(fn).toBe("shielded_transfer");
    expect(sender).toEqual({ _address: "GSOURCEPUBLICKEY" });
    expect(intent).toMatchObject({ _scval: "intent_1" });
    expect(amount).toMatchObject({ _scval: "2500.00" });
    expect(asset).toMatchObject({ _scval: "USDC" });
    expect(commitment).toMatchObject({ _scval: "0xc0ffee" });
  });

  it("never attaches a classic memo — Soroban txs reject memos (regression #30)", async () => {
    const { buildAndSubmitPrivatePayment } = await import("../../../lib/stellar/client");
    await buildAndSubmitPrivatePayment({
      intentId: "intent_1", amount: "1.00", sourceAsset: "USDC", commitment: "0xc0ffee",
    });
    expect(addMemo).not.toHaveBeenCalled();
  });

  it("never returns a transaction the network did not apply", async () => {
    getTransaction.mockResolvedValue({ status: "NOT_FOUND", latestLedgerCloseTime: Math.floor(Date.now() / 1000) + 61 });
    const { buildAndSubmitPrivatePayment } = await import("../../../lib/stellar/client");
    await expect(
      buildAndSubmitPrivatePayment({ intentId: "i", amount: "1", sourceAsset: "USDC", commitment: "0xc" }),
    ).rejects.toMatchObject({ name: "TransactionNotAppliedError", status: 503 });
  });

  it("throws when the network rejects the submission", async () => {
    sendTransaction.mockResolvedValueOnce({ status: "ERROR", errorResultXdr: "AAAA" });
    const { buildAndSubmitPrivatePayment } = await import("../../../lib/stellar/client");
    await expect(
      buildAndSubmitPrivatePayment({ intentId: "i", amount: "1", sourceAsset: "USDC", commitment: "0xc" }),
    ).rejects.toThrow(/submission/i);
  });
});

describe("buildAndSubmitPrivatePayment — simulation refusals (#287)", () => {
  const args = { intentId: "intent_1", amount: "1", sourceAsset: "USDC", commitment: "0xc" };

  it("maps the contract's AlreadyRecorded error to a typed 409 and submits nothing", async () => {
    prepareTransaction.mockRejectedValueOnce(new Error("HostError: Error(Contract, #1)"));
    const { buildAndSubmitPrivatePayment } = await import("../../../lib/stellar/client");
    await expect(buildAndSubmitPrivatePayment(args)).rejects.toMatchObject({
      name: "IntentAlreadyRecordedError", status: 409, retryable: false, intentId: "intent_1",
    });
    expect(sendTransaction).not.toHaveBeenCalled();
  });

  it("rethrows any other simulation error unchanged", async () => {
    const err = new Error("HostError: Error(Contract, #2)");
    prepareTransaction.mockRejectedValueOnce(err);
    const { buildAndSubmitPrivatePayment } = await import("../../../lib/stellar/client");
    await expect(buildAndSubmitPrivatePayment(args)).rejects.toBe(err);
    expect(sendTransaction).not.toHaveBeenCalled();
  });
});

describe("getContractEvents", () => {
  it("maps Soroban getEvents into [{txHash, ledger, proofHash}]", async () => {
    getEvents.mockResolvedValueOnce({
      events: [
        { txHash: "tx1", ledger: 600, value: "proofhash_1" },
        { txHash: "tx2", ledger: 601, value: "proofhash_2" },
      ],
    });
    const { getContractEvents } = await import("../../../lib/stellar/client");
    const out = await getContractEvents({ contractId: "CCONTRACTID", topic: "shielded", startLedger: 500 });
    expect(out).toEqual([
      { txHash: "tx1", ledger: 600, proofHash: "proofhash_1" },
      { txHash: "tx2", ledger: 601, proofHash: "proofhash_2" },
    ]);
    expect(getEvents).toHaveBeenCalledWith(
      expect.objectContaining({ startLedger: 500 }),
    );
  });

  it("reads page by page up to the latest ledger (#322)", async () => {
    const cursorAt = (ledger: number) => `${BigInt(ledger) << 32n}-0`;
    getEvents.mockClear();
    getEvents
      .mockResolvedValueOnce({ events: [], latestLedger: 25_000, cursor: cursorAt(10_500) })
      .mockResolvedValueOnce({ events: [], latestLedger: 25_001, cursor: cursorAt(20_500) })
      .mockResolvedValueOnce({
        events: [{ txHash: "tx9", ledger: 24_000, value: "ph" }], latestLedger: 25_002, cursor: cursorAt(25_002),
      });
    const { getContractEvents } = await import("../../../lib/stellar/client");
    const out = await getContractEvents({ contractId: "C", topic: "intent_1", startLedger: 500 });
    expect(out).toEqual([{ txHash: "tx9", ledger: 24_000, proofHash: "ph" }]);
    expect(getEvents).toHaveBeenCalledTimes(3);
    expect(getEvents.mock.calls[1]![0]).toMatchObject({ cursor: cursorAt(10_500) });
    expect(getEvents.mock.calls[1]![0]).not.toHaveProperty("startLedger");
  });

  it("filters by the intentId topic as an XDR-encoded ScVal, not raw text (#31)", async () => {
    getEvents.mockResolvedValueOnce({ events: [] });
    const { getContractEvents } = await import("../../../lib/stellar/client");
    await getContractEvents({ contractId: "CCONTRACTID", topic: "intent_1", startLedger: 1 });
    expect(getEvents).toHaveBeenCalledWith({
      startLedger: 1,
      filters: [
        {
          type: "contract",
          contractIds: ["CCONTRACTID"],
          topics: [["xdr(intent_1)"]],
        },
      ],
    });
  });

  it("decodes ScVal event values into the proofHash string (#31)", async () => {
    getEvents.mockResolvedValueOnce({
      events: [{ txHash: "tx9", ledger: 700, value: { _scval: "0xcommitment" } }],
    });
    const { getContractEvents } = await import("../../../lib/stellar/client");
    const out = await getContractEvents({ contractId: "C", topic: "intent_9", startLedger: 1 });
    expect(out).toEqual([{ txHash: "tx9", ledger: 700, proofHash: "0xcommitment" }]);
  });

  it("decodes the post-#285 [sender, commitment] value into proofHash + sender", async () => {
    getEvents.mockResolvedValueOnce({
      events: [{ txHash: "tx10", ledger: 701, value: { _scval: ["GSENDER", "0xcommitment"] } }],
    });
    const { getContractEvents } = await import("../../../lib/stellar/client");
    const out = await getContractEvents({ contractId: "C", topic: "intent_10", startLedger: 1 });
    expect(out).toEqual([{ txHash: "tx10", ledger: 701, proofHash: "0xcommitment", sender: "GSENDER" }]);
  });

  it("rejects a malformed tuple value rather than guessing which part is the commitment", async () => {
    getEvents.mockResolvedValueOnce({
      events: [{ txHash: "txbad2", ledger: 802, value: { _scval: ["GSENDER", 42] } }],
    });
    const { getContractEvents } = await import("../../../lib/stellar/client");
    await expect(
      getContractEvents({ contractId: "C", topic: "intent_bad2", startLedger: 1 }),
    ).rejects.toThrow(/expected string commitment/i);
  });

  it("throws on a non-string decoded value instead of persisting '[object Object]'", async () => {
    // SDK/RPC shape drift: value decodes to an object, not the string commitment.
    getEvents.mockResolvedValueOnce({
      events: [{ txHash: "txbad", ledger: 800, value: { _scval: { unexpected: true } } }],
    });
    const { getContractEvents } = await import("../../../lib/stellar/client");
    await expect(
      getContractEvents({ contractId: "C", topic: "intent_bad", startLedger: 1 }),
    ).rejects.toThrow(/expected string commitment/i);
  });
});

describe("looking up a transaction with an unknown outcome", () => {
  it("returns the ledger when applied, null when not, and a 503 when the RPC does not answer", async () => {
    const { appliedInLedger } = await import("../../../lib/stellar/client");
    await expect(appliedInLedger("h")).resolves.toBe(555);
    getTransaction.mockResolvedValueOnce({ status: "NOT_FOUND" });
    await expect(appliedInLedger("h")).resolves.toBeNull();
    getTransaction.mockResolvedValueOnce({ status: "FAILED", ledger: 556 });
    await expect(appliedInLedger("h")).resolves.toBeNull();
    getTransaction.mockRejectedValueOnce(new Error("down"));
    await expect(appliedInLedger("h")).rejects.toMatchObject({ status: 503 });
  });

  it("starts the event search inside what the RPC still has", async () => {
    const { recentStartLedger } = await import("../../../lib/stellar/client");
    getHealth.mockResolvedValueOnce({ latestLedger: 100_000, oldestLedger: 10 });
    await expect(recentStartLedger()).resolves.toBe(92_000);
    getHealth.mockResolvedValueOnce({ latestLedger: 100_000, oldestLedger: 99_000 });
    await expect(recentStartLedger()).resolves.toBe(99_000);
    getHealth.mockResolvedValue({ latestLedger: 100_000, oldestLedger: 10_000 });
    await expect(recentStartLedger(40_000)).resolves.toBe(40_000);
    await expect(recentStartLedger(5_000)).resolves.toBe(10_000);
  });
});
