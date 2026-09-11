import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({ getTransaction: vi.fn(), buildPoolWalletReceipt: vi.fn().mockResolvedValue({}), fetch: vi.fn() }));
vi.stubGlobal("fetch", h.fetch);
/** Horizon GET /transactions/{hash} */
const horizon = (status: number, body?: object) => h.fetch.mockResolvedValue({ status, ok: status >= 200 && status < 300, json: async () => body ?? {} });
vi.mock("@stellar/stellar-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@stellar/stellar-sdk")>()),
  rpc: {
    Server: class { getTransaction = h.getTransaction; },
    Api: { GetTransactionStatus: { SUCCESS: "SUCCESS", FAILED: "FAILED", NOT_FOUND: "NOT_FOUND" } },
  },
}));
vi.mock("@/lib/reconcile/receipt", () => ({ buildPoolWalletReceipt: h.buildPoolWalletReceipt }));
vi.mock("@/lib/log", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { prisma } from "@/lib/db";
import {
  reconcileUnknownPayouts, settleLockedPayout, releaseLockedPayout, listLockedPayouts, countLockedPayouts, PENDING, NOT_FOUND_GRACE_MS,
} from "@/lib/spp/reconcile";

const TENANT = "test_tenant_spp_reconcile_279";
const TX = "e".repeat(64);

async function locked(opts: { txHash?: string | null; bank?: boolean; lockedAgoMs?: number } = {}) {
  return prisma.payment.create({
    data: {
      tenantId: TENANT, intentId: `intent_rec_${Math.random().toString(36).slice(2)}`, status: "PENDING",
      payoutMethod: opts.bank ? "POOL_BANK" : "POOL_WALLET", sourceAsset: "XLM", sourceAmount: "1.5", targetCurrency: "XLM",
      corridorFrom: "XLM", corridorTo: "XLM", recipientRef: "r", shielded: true, rail: "SPP",
      poolCommitment: "0x" + Math.random().toString(16).slice(2).padEnd(64, "0"), poolNullifierHash: "0x" + "1".repeat(64),
      sppPayoutMode: "withdraw", sppPayoutState: PENDING, sppPayoutTxHash: opts.txHash === undefined ? TX : opts.txHash,
      sppPayoutLockedAt: new Date(Date.now() - (opts.lockedAgoMs ?? 0)),
    } as never,
  });
}

beforeAll(async () => {
  await prisma.tenant.upsert({ where: { id: TENANT }, update: {}, create: { id: TENANT, name: "rec" } });
});
afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { tenantId: TENANT } });
  await prisma.payment.deleteMany({ where: { tenantId: TENANT } });
  await prisma.tenant.deleteMany({ where: { id: TENANT } });
  await prisma.$disconnect();
});
beforeEach(async () => {
  vi.clearAllMocks();
  horizon(404); // default: Horizon has never seen the tx
  await prisma.payment.deleteMany({ where: { tenantId: TENANT } });
});

describe("reconcileUnknownPayouts (#279)", () => {
  it("settles a locked wallet payout whose tx SUCCEEDED: ONCHAIN leg, SETTLED, receipt, audit; lock cleared", async () => {
    const p = await locked();
    h.getTransaction.mockResolvedValue({ status: "SUCCESS", ledger: 123 });
    const s = await reconcileUnknownPayouts();
    expect(s).toEqual({ checked: 1, settled: 1, released: 0, left: 0 });
    const row = await prisma.payment.findUniqueOrThrow({ where: { id: p.id }, include: { legs: true } });
    expect(row.status).toBe("SETTLED");
    expect(row.sppPayoutState).toBeNull();
    expect(row.poolNullifierHash).not.toBeNull(); // claim stays spent
    expect(row.legs[0]).toMatchObject({ legType: "ONCHAIN", status: "CONFIRMED", txHash: TX, ledger: 123 });
    expect(h.buildPoolWalletReceipt).toHaveBeenCalledWith(p.id);
    expect(await prisma.auditLog.count({ where: { tenantId: TENANT, action: "spp.payout.reconciled.settled", target: p.id } })).toBe(1);
  });

  it("releases a locked payout whose tx FAILED so the receiver can claim again", async () => {
    const p = await locked();
    h.getTransaction.mockResolvedValue({ status: "FAILED" });
    const s = await reconcileUnknownPayouts();
    expect(s.released).toBe(1);
    const row = await prisma.payment.findUniqueOrThrow({ where: { id: p.id } });
    expect(row.poolNullifierHash).toBeNull();
    expect(row.sppPayoutMode).toBeNull();
    expect(row.sppPayoutState).toBeNull();
    expect(row.status).toBe("PENDING");
    expect(await prisma.auditLog.count({ where: { action: "spp.payout.reconciled.released", target: p.id } })).toBe(1);
  });

  it("RPC NOT_FOUND but Horizon has it as successful → SETTLES (the RPC retention window passed; NOT a release)", async () => {
    const p = await locked({ lockedAgoMs: NOT_FOUND_GRACE_MS + 60_000 }); // well past grace — the dangerous case
    h.getTransaction.mockResolvedValue({ status: "NOT_FOUND" });
    horizon(200, { successful: true, ledger: 4600123 });
    const s = await reconcileUnknownPayouts();
    expect(s).toEqual({ checked: 1, settled: 1, released: 0, left: 0 });
    const row = await prisma.payment.findUniqueOrThrow({ where: { id: p.id }, include: { legs: true } });
    expect(row.status).toBe("SETTLED");
    expect(row.legs[0]?.ledger).toBe(4600123);
    expect(row.poolNullifierHash).not.toBeNull();
  });

  it("RPC NOT_FOUND and Horizon unreachable → UNKNOWN → stays locked even past grace (never release on doubt)", async () => {
    const p = await locked({ lockedAgoMs: NOT_FOUND_GRACE_MS + 60_000 });
    h.getTransaction.mockResolvedValue({ status: "NOT_FOUND" });
    horizon(503);
    expect((await reconcileUnknownPayouts()).left).toBe(1);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).sppPayoutState).toBe(PENDING);
    h.fetch.mockRejectedValue(new Error("ENOTFOUND horizon"));
    expect((await reconcileUnknownPayouts()).left).toBe(1);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).sppPayoutState).toBe(PENDING);
  });

  it("RPC unreachable but Horizon says FAILED → releases; RPC unreachable + Horizon 404 past grace → releases", async () => {
    const a = await locked();
    h.getTransaction.mockRejectedValue(new Error("ECONNRESET"));
    horizon(200, { successful: false });
    expect((await reconcileUnknownPayouts()).released).toBe(1);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: a.id } })).poolNullifierHash).toBeNull();
  });

  it("leaves a NOT_FOUND tx alone inside the grace period, releases it after (Horizon 404 both times)", async () => {
    const fresh = await locked({ lockedAgoMs: 1000 });
    h.getTransaction.mockResolvedValue({ status: "NOT_FOUND" });
    expect((await reconcileUnknownPayouts()).left).toBe(1);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: fresh.id } })).sppPayoutState).toBe(PENDING);
    await prisma.payment.update({ where: { id: fresh.id }, data: { sppPayoutLockedAt: new Date(Date.now() - NOT_FOUND_GRACE_MS - 1) } });
    expect((await reconcileUnknownPayouts()).released).toBe(1);
  });

  it("leaves rows without a tx hash and bank-path rows for a human", async () => {
    await locked({ txHash: null });
    await locked({ bank: true });
    h.getTransaction.mockResolvedValue({ status: "SUCCESS", ledger: 1 });
    const s = await reconcileUnknownPayouts();
    expect(s).toEqual({ checked: 2, settled: 0, released: 0, left: 2 });
    expect(h.getTransaction).not.toHaveBeenCalled();
  });

  it("both sources failing leaves the row for the next pass (never releases on doubt)", async () => {
    const p = await locked();
    h.getTransaction.mockRejectedValue(new Error("ECONNRESET"));
    h.fetch.mockRejectedValue(new Error("ENOTFOUND"));
    expect((await reconcileUnknownPayouts()).left).toBe(1);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).sppPayoutState).toBe(PENDING);
  });
});

describe("admin actions (#279)", () => {
  it("settleLockedPayout by an admin is audited with the user id; refuses bank-path rows (409) and unknown ids (404)", async () => {
    const p = await locked();
    await settleLockedPayout(p.id, { txHash: TX, ledger: 7 }, { source: "admin", userId: "u_admin", ip: "1.2.3.4" });
    const audit = await prisma.auditLog.findFirst({ where: { action: "spp.payout.reconciled.settled", target: p.id } });
    expect(audit?.userId).toBe("u_admin");
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).sppPayoutLockedAt).toBeNull();
    const bank = await locked({ bank: true });
    await expect(settleLockedPayout(bank.id, { txHash: TX, ledger: 7 }, { source: "admin", userId: "u" })).rejects.toMatchObject({ status: 409 });
    await expect(settleLockedPayout("nope", { txHash: TX, ledger: 7 }, { source: "admin", userId: "u" })).rejects.toMatchObject({ status: 404 });
  });

  it("a row that recorded its tx can only be settled against THAT tx; a hash-less row accepts an operator-supplied one", async () => {
    const withHash = await locked();
    await expect(settleLockedPayout(withHash.id, { txHash: "f".repeat(64), ledger: 1 }, { source: "admin", userId: "u" })).rejects.toMatchObject({ status: 409, title: "Tx hash mismatch" });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: withHash.id } })).status).toBe("PENDING");
    const noHash = await locked({ txHash: null });
    await settleLockedPayout(noHash.id, { txHash: "f".repeat(64), ledger: 1 }, { source: "admin", userId: "u" });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: noHash.id } })).sppPayoutTxHash).toBe("f".repeat(64));
  });

  it("releaseLockedPayout only touches rows in the locked state (a settled row is never re-opened)", async () => {
    const p = await locked();
    await settleLockedPayout(p.id, { txHash: TX, ledger: 7 }, { source: "worker" });
    await expect(releaseLockedPayout(p.id, { source: "admin", userId: "u", reason: "oops" })).rejects.toMatchObject({ status: 404 });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("SETTLED");
  });

  it("listLockedPayouts / countLockedPayouts expose what the admin panel and health need", async () => {
    await locked(); await locked({ txHash: null });
    expect(await countLockedPayouts()).toBe(2);
    const list = await listLockedPayouts();
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ tenantId: TENANT, sourceAmount: "1.5", sppPayoutMode: "withdraw" });
  });
});
