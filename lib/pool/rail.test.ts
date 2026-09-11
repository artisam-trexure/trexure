import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

// Rail dispatch (#268): SPP module + our-own-pool primitives mocked; the DB is
// real because the SPP path's double-claim guard IS a database row.
const h = vi.hoisted(() => ({
  sppDeposit: vi.fn(),
  sppWithdraw: vi.fn(),
  sppTransfer: vi.fn(),
  sppIsRegistered: vi.fn(),
  ensureTenantIdentity: vi.fn(),
  identityForPayment: vi.fn(),
  submitDeposit: vi.fn(),
  submitWithdraw: vi.fn(),
  envMock: { ENABLE_SPP_RAIL: true, SPP_PER_TENANT_IDENTITIES: false } as { ENABLE_SPP_RAIL: boolean; SPP_PER_TENANT_IDENTITIES: boolean },
}));
vi.mock("@/lib/spp/rail", () => ({ sppDeposit: h.sppDeposit, sppWithdraw: h.sppWithdraw, sppTransfer: h.sppTransfer, sppIsRegistered: h.sppIsRegistered }));
vi.mock("@/lib/spp/identity", () => ({ ensureTenantIdentity: h.ensureTenantIdentity, identityForPayment: h.identityForPayment }));
vi.mock("@/lib/spp/cli", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/spp/cli")>()),
  operatorIdentity: () => OPERATOR,
}));
const OPERATOR = { account: "trexure-op", dataDir: ".spp/data" };
const TENANT_ID = { id: "sid_1", tenantId: "t", alias: "tenant-t", publicKey: "GT", onboardedAt: new Date(), account: "tenant-t", dataDir: ".spp/data/tenants/t", signAs: "trexure-op" };
vi.mock("@/lib/spp/cli", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/spp/cli")>()) }));
vi.mock("@/lib/pool/deposit", () => ({ submitDeposit: h.submitDeposit }));
vi.mock("@/lib/pool/withdraw", () => ({ submitWithdraw: h.submitWithdraw }));
vi.mock("@/lib/pool/sync", () => ({
  poolContractId: () => "COWN",
  poolCapacity: async () => ({ used: 0, capacity: 16, remaining: 16 }),
  syncPoolTree: async () => ({ tree: {}, leaves: [] }),
}));
// Keep the real env (DB URL etc.); only the flag is toggled per test.
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return {
    env: new Proxy(actual.env, {
      get: (t, k) =>
        k === "ENABLE_SPP_RAIL" ? h.envMock.ENABLE_SPP_RAIL : k === "SPP_PER_TENANT_IDENTITIES" ? h.envMock.SPP_PER_TENANT_IDENTITIES : Reflect.get(t, k),
    }),
  };
});
vi.mock("@/lib/log", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { prisma } from "@/lib/db";
import { parseNote } from "@/lib/pool/note";
import { createRailDeposit, createRailWithdraw, stroopsToXlm, assertPoolCapacity } from "@/lib/pool/service";
import { SppOutcomeUnknownError } from "@/lib/spp/cli";

const TENANT = "test_tenant_rail_268";
const hex32 = (x: bigint): string => "0x" + x.toString(16).padStart(64, "0");

async function paymentFor(note: string, rail: "SPP" | "TREXURE_POOL") {
  const n = parseNote(note);
  return prisma.payment.create({
    data: {
      tenantId: TENANT,
      intentId: `intent_rail_${Math.random().toString(36).slice(2)}`,
      status: "PENDING",
      payoutMethod: "POOL_WALLET",
      sourceAsset: "XLM",
      sourceAmount: "2.5",
      targetCurrency: "XLM",
      corridorFrom: "XLM",
      corridorTo: "XLM",
      recipientRef: "r",
      shielded: true,
      poolCommitment: hex32(n.commitment),
      rail,
    } as never,
  });
}

beforeAll(async () => {
  await prisma.tenant.upsert({ where: { id: TENANT }, update: {}, create: { id: TENANT, name: "rail" } });
});
afterAll(async () => {
  await prisma.payment.deleteMany({ where: { tenantId: TENANT } });
  await prisma.receiver.deleteMany({ where: { id: "rcv_rail_279" } });
  await prisma.tenant.deleteMany({ where: { id: TENANT } });
  await prisma.$disconnect();
});
beforeEach(() => {
  vi.clearAllMocks();
  h.envMock.ENABLE_SPP_RAIL = true;
  h.envMock.SPP_PER_TENANT_IDENTITIES = false;
  h.ensureTenantIdentity.mockResolvedValue(TENANT_ID);
  h.identityForPayment.mockImplementation(async (p: { sppIdentityId: string | null }) => (p.sppIdentityId ? TENANT_ID : OPERATOR));
  h.sppDeposit.mockResolvedValue({ txHash: "spp_dep", ledger: 10, commitment: "0xsppnote", explorerUrl: "https://x/spp_dep" });
  h.sppWithdraw.mockResolvedValue({ txHash: "spp_wd", ledger: 11, explorerUrl: "https://x/spp_wd" });
  h.sppTransfer.mockResolvedValue({ txHash: "spp_tr", ledger: 12, explorerUrl: "https://x/spp_tr" });
  h.sppIsRegistered.mockResolvedValue(false);
});

describe("stroopsToXlm", () => {
  it("is exact and drops trailing zeros", () => {
    expect(stroopsToXlm(25_000_000n)).toBe("2.5");
    expect(stroopsToXlm(1n)).toBe("0.0000001");
    expect(stroopsToXlm(12_345_678_901_234_567n)).toBe("1234567890.1234567");
  });
});

describe("createRailDeposit", () => {
  it("on SPP: deposits via the operator, mints a Trexure claim note, and reports both commitments", async () => {
    const r = await createRailDeposit({ amount: "2.5" });
    expect(h.sppDeposit).toHaveBeenCalledWith("2.5", OPERATOR);
    expect(r.sppIdentityId).toBeUndefined();
    expect(h.submitDeposit).not.toHaveBeenCalled();
    expect(r.rail).toBe("SPP");
    expect(r.sppCommitment).toBe("0xsppnote");
    expect(r.txHash).toBe("spp_dep");
    expect(r.note).toMatch(/^trexure-note-v1-/);
    expect(parseNote(r.note).amount).toBe(25_000_000n);
    expect(r.commitment).toBe(hex32(parseNote(r.note).commitment));
  });

  it("with the flag off: our own pool, rail TREXURE_POOL, no SPP fields", async () => {
    h.envMock.ENABLE_SPP_RAIL = false;
    h.submitDeposit.mockResolvedValue({ noteString: "trexure-note-v1-x", commitment: Buffer.alloc(32, 1), txHash: "own", ledger: 1 });
    const r = await createRailDeposit({ amount: "1" }, { skipCapacityCheck: true });
    expect(r.rail).toBe("TREXURE_POOL");
    expect(r.sppCommitment).toBeUndefined();
    expect(h.sppDeposit).not.toHaveBeenCalled();
  });
});

describe("assertPoolCapacity", () => {
  it("is a no-op on the SPP rail but still guards our own pool even while the flag is on", async () => {
    h.envMock.ENABLE_SPP_RAIL = true;
    await expect(assertPoolCapacity(1000, "SPP")).resolves.toBeUndefined();
    // poolCapacity is mocked to 16 free slots → 1000 on our pool must 409.
    await expect(assertPoolCapacity(1000, "TREXURE_POOL")).rejects.toMatchObject({ status: 409 });
    await expect(assertPoolCapacity(1000)).resolves.toBeUndefined(); // default = active rail = SPP
  });
});

describe("per-tenant identities (#278)", () => {
  it("with SPP_PER_TENANT_IDENTITIES on, a deposit is funded from the tenant's own identity and records it", async () => {
    h.envMock.SPP_PER_TENANT_IDENTITIES = true;
    const r = await createRailDeposit({ amount: "2.5" }, { tenantId: "t" });
    expect(h.ensureTenantIdentity).toHaveBeenCalledWith("t");
    expect(h.sppDeposit).toHaveBeenCalledWith("2.5", TENANT_ID);
    expect(r.sppIdentityId).toBe("sid_1");
  });

  it("with the flag off (or no tenantId) the platform operator funds it and no identity is recorded", async () => {
    h.envMock.SPP_PER_TENANT_IDENTITIES = true;
    await createRailDeposit({ amount: "2.5" });
    expect(h.ensureTenantIdentity).not.toHaveBeenCalled();
    expect(h.sppDeposit).toHaveBeenLastCalledWith("2.5", OPERATOR);
  });

  it("a withdraw pays from the identity that funded the payout — tenant rows via the tenant, older rows via the operator", async () => {
    const dep = await createRailDeposit({ amount: "2.5" });
    const tenantRow = { ...(await paymentFor(dep.note, "SPP")), sppIdentityId: "sid_1" };
    await createRailWithdraw({ payment: tenantRow, note: dep.note, recipient: "G1" });
    expect(h.sppWithdraw).toHaveBeenLastCalledWith(expect.objectContaining({ identity: TENANT_ID }));
    const dep2 = await createRailDeposit({ amount: "2.5" });
    const oldRow = await paymentFor(dep2.note, "SPP");
    await createRailWithdraw({ payment: oldRow, note: dep2.note, recipient: "G1" });
    expect(h.sppWithdraw).toHaveBeenLastCalledWith(expect.objectContaining({ identity: OPERATOR }));
  });
});

describe("createRailWithdraw payout mode (#269)", () => {
  it("pays a registry-registered recipient with a private TRANSFER and records the mode", async () => {
    h.sppIsRegistered.mockResolvedValue(true);
    const dep = await createRailDeposit({ amount: "2.5" });
    const payment = await paymentFor(dep.note, "SPP");
    const r = await createRailWithdraw({ payment, note: dep.note, recipient: "GREG" });
    expect(h.sppTransfer).toHaveBeenCalledWith({ amountXlm: "2.5", recipient: "GREG", timeoutMs: undefined, identity: OPERATOR });
    expect(h.sppWithdraw).not.toHaveBeenCalled();
    expect(r).toMatchObject({ txHash: "spp_tr", mode: "transfer" });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).sppPayoutMode).toBe("transfer");
  });

  it("pays an unregistered recipient with a public WITHDRAW", async () => {
    const dep = await createRailDeposit({ amount: "2.5" });
    const payment = await paymentFor(dep.note, "SPP");
    const r = await createRailWithdraw({ payment, note: dep.note, recipient: "GNEW" });
    expect(h.sppWithdraw).toHaveBeenCalledTimes(1);
    expect(h.sppTransfer).not.toHaveBeenCalled();
    expect(r.mode).toBe("withdraw");
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).sppPayoutMode).toBe("withdraw");
  });

  it("forcePublic (bank/custody path) always withdraws even for a registered address, without a lookup", async () => {
    h.sppIsRegistered.mockResolvedValue(true);
    const dep = await createRailDeposit({ amount: "2.5" });
    const payment = await paymentFor(dep.note, "SPP");
    const r = await createRailWithdraw({ payment, note: dep.note, recipient: "GCUSTODY", forcePublic: true });
    expect(r.mode).toBe("withdraw");
    expect(h.sppIsRegistered).not.toHaveBeenCalled();
    expect(h.sppTransfer).not.toHaveBeenCalled();
  });

  it("falls back to a withdraw when the registry lookup fails (money still arrives; logged)", async () => {
    h.sppIsRegistered.mockRejectedValue(new Error("RPC down"));
    const dep = await createRailDeposit({ amount: "2.5" });
    const payment = await paymentFor(dep.note, "SPP");
    const r = await createRailWithdraw({ payment, note: dep.note, recipient: "GREG" });
    expect(r.mode).toBe("withdraw");
  });

  it("clears the recorded mode when a clean pre-submission failure gives the claim back", async () => {
    h.sppIsRegistered.mockResolvedValue(true);
    h.sppTransfer.mockRejectedValueOnce(new Error("insufficient balance"));
    const dep = await createRailDeposit({ amount: "2.5" });
    const payment = await paymentFor(dep.note, "SPP");
    await expect(createRailWithdraw({ payment, note: dep.note, recipient: "GREG" })).rejects.toThrow("insufficient balance");
    const row = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(row.poolNullifierHash).toBeNull();
    expect(row.sppPayoutMode).toBeNull();
  });
});

describe("createRailWithdraw", () => {
  it("on an SPP payment: marks the claim atomically, withdraws the note's amount to the recipient", async () => {
    const dep = await createRailDeposit({ amount: "2.5" });
    const payment = await paymentFor(dep.note, "SPP");
    const r = await createRailWithdraw({ payment, note: dep.note, recipient: "GRECIPIENT" });
    expect(h.sppWithdraw).toHaveBeenCalledWith({ amountXlm: "2.5", recipient: "GRECIPIENT", timeoutMs: undefined, identity: OPERATOR });
    expect(r.txHash).toBe("spp_wd");
    const row = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(row.poolNullifierHash).toBe(hex32(parseNote(dep.note).nullifierHash));
  });

  it("rejects a second claim of the same SPP payment with 409 and never withdraws twice", async () => {
    const dep = await createRailDeposit({ amount: "2.5" });
    const payment = await paymentFor(dep.note, "SPP");
    await createRailWithdraw({ payment, note: dep.note, recipient: "G1" });
    await expect(createRailWithdraw({ payment, note: dep.note, recipient: "G2" })).rejects.toMatchObject({ status: 409 });
    expect(h.sppWithdraw).toHaveBeenCalledTimes(1);
  });

  it("gives the claim back when the SPP withdraw throws (money did not move)", async () => {
    const dep = await createRailDeposit({ amount: "2.5" });
    const payment = await paymentFor(dep.note, "SPP");
    h.sppWithdraw.mockRejectedValueOnce(new Error("RPC down"));
    await expect(createRailWithdraw({ payment, note: dep.note, recipient: "G1" })).rejects.toThrow("RPC down");
    const row = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(row.poolNullifierHash).toBeNull();
    // …and a retry succeeds.
    await expect(createRailWithdraw({ payment, note: dep.note, recipient: "G1" })).resolves.toMatchObject({ txHash: "spp_wd" });
  });

  it("does NOT re-open the claim when the payout outcome is unknown (timeout / post-submission failure) — second claim still 409", async () => {
    const dep = await createRailDeposit({ amount: "2.5" });
    const payment = await paymentFor(dep.note, "SPP");
    h.sppWithdraw.mockRejectedValueOnce(new SppOutcomeUnknownError("spp withdraw timed out after 120000 ms", "f".repeat(64)));
    await expect(createRailWithdraw({ payment, note: dep.note, recipient: "G1" })).rejects.toMatchObject({
      status: 502,
      title: "Payout outcome unknown",
      detail: expect.stringMatching(/do not retry/i),
    });
    const row = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(row.poolNullifierHash).not.toBeNull(); // locked pending reconciliation
    await expect(createRailWithdraw({ payment, note: dep.note, recipient: "G1" })).rejects.toMatchObject({ status: 409 });
    expect(h.sppWithdraw).toHaveBeenCalledTimes(1);
  });

  it("persists the claiming receiverId at lock time so a reconciled settle matches the happy path (#279)", async () => {
    const dep = await createRailDeposit({ amount: "2.5" });
    const payment = await paymentFor(dep.note, "SPP");
    await prisma.receiver.upsert({ where: { id: "rcv_rail_279" }, update: {}, create: { id: "rcv_rail_279", email: "rcv279@example.test", passwordHash: "x" } });
    h.sppWithdraw.mockRejectedValueOnce(new SppOutcomeUnknownError("timed out", null));
    await expect(createRailWithdraw({ payment, note: dep.note, recipient: "G1", receiverId: "rcv_rail_279" })).rejects.toMatchObject({ status: 502 });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).receiverId).toBe("rcv_rail_279");
  });

  it("refuses an SPP payment when the rail is switched off (409), leaving the claim unspent", async () => {
    const dep = await createRailDeposit({ amount: "2.5" });
    const payment = await paymentFor(dep.note, "SPP");
    h.envMock.ENABLE_SPP_RAIL = false;
    await expect(createRailWithdraw({ payment, note: dep.note, recipient: "G1" })).rejects.toMatchObject({ status: 409 });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).poolNullifierHash).toBeNull();
  });

  it("dispatches a TREXURE_POOL payment to our own pool even while the SPP flag is on", async () => {
    h.envMock.ENABLE_SPP_RAIL = false;
    h.submitDeposit.mockResolvedValue({ noteString: "trexure-note-v1-y", commitment: Buffer.alloc(32, 2), txHash: "own", ledger: 1 });
    h.envMock.ENABLE_SPP_RAIL = true;
    // A real Trexure note for the own-pool path (parseNote must succeed).
    const dep = await createRailDeposit({ amount: "1" });
    const payment = await paymentFor(dep.note, "TREXURE_POOL");
    h.submitWithdraw.mockResolvedValue({ txHash: "own_wd", ledger: 2 });
    // syncPoolTree is mocked with no leaves → our pool rejects the unknown note (422): proves the OWN path ran.
    await expect(createRailWithdraw({ payment, note: dep.note, recipient: "G1" })).rejects.toMatchObject({ status: 422 });
    expect(h.sppWithdraw).not.toHaveBeenCalled();
  });
});
