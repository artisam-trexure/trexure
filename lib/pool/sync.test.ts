import { beforeEach, describe, expect, it, vi } from "vitest";
import { nativeToScVal, xdr } from "@stellar/stellar-sdk";

const rpcMock = vi.hoisted(() => ({ getHealth: vi.fn(), getLatestLedger: vi.fn(), getEvents: vi.fn(), getContractData: vi.fn() }));
vi.mock("@stellar/stellar-sdk", async (original) => {
  const sdk = await original<typeof import("@stellar/stellar-sdk")>();
  return { ...sdk, rpc: { ...sdk.rpc, Server: vi.fn().mockImplementation(function () { return rpcMock; }) } };
});
const envMock = vi.hoisted(() => ({ STELLAR_RPC_URL: "https://rpc.test", POOL_CONTRACT_ID: "CPOOLTEST" }));
vi.mock("@/lib/env", () => ({ env: envMock }));

import poolDeploy from "@/zk/pool-deploy.json";
import { poolCapacity, syncPoolLeaves } from "./sync";

/** Far past any real deploy ledger, so the scan start does not depend on zk/pool-deploy.json. */
const LATEST = 99_000_000;
/** A `deposit` event: (commitment, leaf index, …). */
const deposit = (commitment: number, index: number): { value: xdr.ScVal } => ({
  value: nativeToScVal([Buffer.alloc(32, commitment), index, Buffer.alloc(32)]),
});
/** The pool contract's instance storage with its deposit counter. */
const instanceWith = (count: number) => ({
  val: {
    contractData: () => ({
      val: () => ({
        instance: () => ({
          storage: () => [
            new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Depth")]), val: xdr.ScVal.scvU32(4) }),
            new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("NextIndex")]), val: xdr.ScVal.scvU32(count) }),
          ],
        }),
      }),
    }),
  },
});
const cursorAt = (ledger: number) => `${BigInt(ledger) << 32n}-0`;
const commitmentOf = (byte: number) => BigInt("0x" + Buffer.alloc(32, byte).toString("hex"));

beforeEach(() => {
  vi.clearAllMocks();
  envMock.POOL_CONTRACT_ID = "CPOOLTEST";
  rpcMock.getHealth.mockResolvedValue({ status: "healthy", latestLedger: LATEST, oldestLedger: LATEST - 120_959, ledgerRetentionWindow: 120_960 });
  rpcMock.getContractData.mockResolvedValue(instanceWith(2));
  // What the installed SDK does with testnet's current ledger header.
  rpcMock.getLatestLedger.mockRejectedValue(new TypeError("XDR Read Error: unknown StellarValueType member for value 3"));
});

describe("syncPoolLeaves", () => {
  it("does not depend on decoding the ledger header", async () => {
    rpcMock.getContractData.mockResolvedValue(instanceWith(1));
    rpcMock.getEvents.mockResolvedValue({ events: [deposit(1, 0)], cursor: cursorAt(LATEST) });
    await expect(syncPoolLeaves()).resolves.toEqual([commitmentOf(1)]);
    expect(rpcMock.getEvents.mock.calls[0]![0]).toMatchObject({ startLedger: LATEST - 120_000 });
  });

  describe("where the scan starts, soon after a new pool is recorded", () => {
    const latest = poolDeploy.deployLedger + 1_000;
    beforeEach(() => {
      rpcMock.getHealth.mockResolvedValue({ latestLedger: latest });
      rpcMock.getEvents.mockResolvedValue({ events: [deposit(1, 0), deposit(2, 1)], cursor: cursorAt(latest) });
    });

    it.each([
      ["at its deploy ledger for the recorded pool", poolDeploy.poolContractId, poolDeploy.deployLedger],
      ["at the edge of the RPC's history for any other pool", "CPOOLTEST", latest - 120_000],
    ])("%s", async (_name, contractId, startLedger) => {
      envMock.POOL_CONTRACT_ID = contractId;
      await syncPoolLeaves();
      expect(rpcMock.getEvents.mock.calls[0]![0]).toMatchObject({ startLedger, filters: [{ contractIds: [contractId] }] });
    });
  });

  it("pages until the scan reaches the latest ledger and orders leaves by index", async () => {
    rpcMock.getEvents
      .mockResolvedValueOnce({ events: [deposit(2, 1)], cursor: cursorAt(LATEST - 60_000) })
      .mockResolvedValueOnce({ events: [deposit(1, 0), deposit(2, 1)], cursor: cursorAt(LATEST) });
    await expect(syncPoolLeaves()).resolves.toEqual([commitmentOf(1), commitmentOf(2)]);
    expect(rpcMock.getEvents).toHaveBeenCalledTimes(2);
  });

  it("reports the pool's free slots", async () => {
    rpcMock.getEvents.mockResolvedValue({ events: [deposit(1, 0), deposit(2, 1)], cursor: cursorAt(LATEST) });
    await expect(poolCapacity()).resolves.toEqual({ used: 2, capacity: 16, remaining: 14 });
  });

  it("accepts an empty pool", async () => {
    rpcMock.getContractData.mockResolvedValue(instanceWith(0));
    rpcMock.getEvents.mockResolvedValue({ events: [], cursor: cursorAt(LATEST) });
    await expect(poolCapacity()).resolves.toEqual({ used: 0, capacity: 16, remaining: 16 });
  });

  it("accepts a deposit made after the counter was read", async () => {
    rpcMock.getEvents.mockResolvedValue({ events: [deposit(1, 0), deposit(2, 1), deposit(3, 2)], cursor: cursorAt(LATEST) });
    await expect(syncPoolLeaves()).resolves.toHaveLength(3);
  });

  it.each([
    ["all deposits have aged out of the RPC", 10, []],
    ["only the newer deposits are left", 3, [deposit(3, 2)]],
    ["an old deposit is missing but newer ones make up the count", 2, [deposit(2, 1), deposit(3, 2)]],
  ])("refuses with a 503 when %s", async (_name, count, events) => {
    rpcMock.getContractData.mockResolvedValue(instanceWith(count));
    rpcMock.getEvents.mockResolvedValue({ events, cursor: cursorAt(LATEST) });
    await expect(poolCapacity()).rejects.toMatchObject({ status: 503, title: "Shielded pool unavailable" });
  });
});
