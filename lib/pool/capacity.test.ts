import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the network layer: `poolCapacity` (RPC event scan) and `submitDeposit`
// (SAC transfer + on-chain insert) so we exercise only the guard logic.
const { poolCapacity, submitDeposit } = vi.hoisted(() => ({
  poolCapacity: vi.fn(),
  submitDeposit: vi.fn(),
}));
vi.mock("./sync", () => ({
  poolContractId: () => "CPOOLTEST",
  poolCapacity,
  syncPoolTree: vi.fn(),
}));
vi.mock("./deposit", () => ({ submitDeposit }));

import { assertPoolCapacity, createPoolDeposit } from "./service";

beforeEach(() => {
  poolCapacity.mockReset();
  submitDeposit.mockReset();
});

describe("assertPoolCapacity (shielded pool TreeFull guard, #—staging)", () => {
  it("passes when the pool has room for the requested deposits", async () => {
    poolCapacity.mockResolvedValue({ used: 10, capacity: 16, remaining: 6 });
    await expect(assertPoolCapacity(6)).resolves.toBeUndefined();
  });

  it("rejects with 409 when the pool is full (single-deposit wording)", async () => {
    poolCapacity.mockResolvedValue({ used: 16, capacity: 16, remaining: 0 });
    await expect(assertPoolCapacity(1)).rejects.toMatchObject({
      status: 409,
      title: "Shielded pool full",
      detail: expect.stringContaining("16 of 16 leaves used"),
    });
  });

  it("rejects with 409 and batch wording when a batch overflows the free slots", async () => {
    poolCapacity.mockResolvedValue({ used: 14, capacity: 16, remaining: 2 });
    await expect(assertPoolCapacity(5)).rejects.toThrow(
      /only 2 free slots of 16, but this batch needs 5/,
    );
  });
});

describe("createPoolDeposit capacity guard", () => {
  it("refuses to deposit into a full pool and never attempts the SAC transfer", async () => {
    poolCapacity.mockResolvedValue({ used: 16, capacity: 16, remaining: 0 });
    await expect(createPoolDeposit({ amount: "1.0000000" })).rejects.toMatchObject({ status: 409 });
    expect(submitDeposit).not.toHaveBeenCalled();
  });

  it("deposits when there is room", async () => {
    poolCapacity.mockResolvedValue({ used: 3, capacity: 16, remaining: 13 });
    submitDeposit.mockResolvedValue({
      noteString: "trexure-note",
      commitment: Buffer.from("ab", "hex"),
      txHash: "tx1",
      ledger: 42,
    });
    const res = await createPoolDeposit({ amount: "1.0000000" });
    expect(res.txHash).toBe("tx1");
    expect(submitDeposit).toHaveBeenCalledOnce();
  });

  it("skips the capacity check on the batch path (skipCapacityCheck)", async () => {
    submitDeposit.mockResolvedValue({
      noteString: "trexure-note",
      commitment: Buffer.from("ab", "hex"),
      txHash: "tx2",
      ledger: 43,
    });
    await createPoolDeposit({ amount: "1.0000000" }, { skipCapacityCheck: true });
    expect(poolCapacity).not.toHaveBeenCalled();
    expect(submitDeposit).toHaveBeenCalledOnce();
  });
});
