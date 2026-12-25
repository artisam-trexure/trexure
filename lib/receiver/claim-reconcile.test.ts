import { describe, it, expect, beforeEach, afterAll, afterEach, vi } from "vitest";
import { Account, Address, Contract, Keypair, Networks, TransactionBuilder, nativeToScVal } from "@stellar/stellar-sdk";

// Only the network is faked: the pool withdraw and the lookup by the claim flow,
// and Horizon's answer. The DB, the claim flow and the receipt builder are real.
const { createRailWithdraw, appliedInLedger, fetchMock } = vi.hoisted(() => ({
  createRailWithdraw: vi.fn(),
  appliedInLedger: vi.fn(),
  fetchMock: vi.fn(),
}));
vi.mock("@/lib/pool/service", () => ({
  createRailWithdraw,
  explorerUrl: (hash: string) => `https://explorer.test/${hash}`,
  custodyAddress: () => "GCUSTODYTEST",
}));
vi.mock("@/lib/stellar/client", () => ({ appliedInLedger }));
vi.mock("@/lib/anchor/mock", () => ({ triggerMockPayout: vi.fn() }));

import { prisma } from "@/lib/db";
import { submitClaim } from "@/lib/receiver/claim";
import { settleUnfinishedWalletClaims } from "@/lib/receiver/claim-reconcile";
import { generateNote, serializeNote } from "@/lib/pool/note";
import { poolContractId } from "@/lib/pool/sync";
import { TransactionOutcomeUnknownError } from "@/lib/stellar/submit";

const TENANT = "test_tenant_claim_reconcile";
const EMAIL = "claim_reconcile@example.com";
const G = Keypair.random().publicKey();
const TX = "a".repeat(64);
const WALLET = { method: "wallet" as const, address: G };
const BANK = { method: "bank" as const, bankCode: "BDO", accountName: "Alice Dev", accountNumber: "0012345678" };

const note = generateNote(10_000_000n);
const hex32 = (x: bigint) => "0x" + x.toString(16).padStart(64, "0");
const nullifier = hex32(note.nullifierHash);

let receiverId: string;
let paymentId: string;

/** A signed pool call as Horizon returns it: the nullifier is `withdraw`'s fifth argument. */
function envelope({ contractId = poolContractId(), fn = "withdraw" } = {}): string {
  const kp = Keypair.random();
  const bytes = (n: number) => nativeToScVal(Buffer.alloc(n, 1), { type: "bytes" });
  const op = new Contract(contractId).call(
    fn,
    bytes(96), bytes(192), bytes(96), bytes(32),
    nativeToScVal(Buffer.from(nullifier.slice(2), "hex"), { type: "bytes" }),
    new Address(G).toScVal(),
    bytes(32),
    nativeToScVal(10_000_000n, { type: "i128" }),
  );
  const tx = new TransactionBuilder(new Account(kp.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(op).setTimeout(60).build();
  tx.sign(kp);
  return tx.toXDR();
}

const horizon = (body: object, status = 200) => fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status }));
const applied = (xdr = envelope()) => horizon({ successful: true, ledger: 321, envelope_xdr: xdr });

const claim = (payout: typeof WALLET | typeof BANK) =>
  submitClaim({ receiverId }, { note: serializeNote(note), payout });
const load = () => prisma.payment.findUniqueOrThrow({ where: { id: paymentId }, include: { legs: true, receipt: true } });

/** A claim that was sent but never confirmed, made through the real claim flow. */
async function unconfirmed(payout: typeof WALLET | typeof BANK, txHash = TX) {
  createRailWithdraw.mockRejectedValueOnce(new TransactionOutcomeUnknownError(txHash));
  await expect(claim(payout)).rejects.toMatchObject({ status: 502 });
}

beforeEach(async () => {
  createRailWithdraw.mockReset();
  appliedInLedger.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  await prisma.tenant.upsert({ where: { id: TENANT }, update: {}, create: { id: TENANT, name: TENANT } });
  receiverId = (await prisma.receiver.upsert({ where: { email: EMAIL }, update: {}, create: { email: EMAIL, passwordHash: "x" } })).id;
  await prisma.payment.deleteMany({ where: { tenantId: TENANT } });
  paymentId = (
    await prisma.payment.create({
      data: {
        tenantId: TENANT, intentId: "intent_claim_reconcile", status: "PENDING", payoutMethod: "POOL_WALLET",
        sourceAsset: "XLM", sourceAmount: "10", targetCurrency: "XLM", corridorFrom: "XLM", corridorTo: "XLM",
        recipientRef: "Alice", shielded: true, poolCommitment: hex32(note.commitment),
      },
    })
  ).id;
});

afterEach(() => vi.unstubAllGlobals());

afterAll(async () => {
  await prisma.payment.deleteMany({ where: { tenantId: TENANT } });
  await prisma.receiver.deleteMany({ where: { email: EMAIL } });
  await prisma.tenant.deleteMany({ where: { id: TENANT } });
  await prisma.$disconnect();
});

describe("settleUnfinishedWalletClaims", () => {
  it("settles a claim nobody retried, exactly like a confirmed one", async () => {
    await prisma.notification.create({ data: { receiverId, paymentId, type: "CLAIM" } });
    await unconfirmed(WALLET);
    applied();

    await expect(settleUnfinishedWalletClaims()).resolves.toEqual({ checked: 1, settled: 1 });

    const p = await load();
    expect(p).toMatchObject({ status: "SETTLED", payoutMethod: "POOL_WALLET", poolNullifierHash: nullifier, receiverId });
    expect(p.legs).toMatchObject([{ legType: "ONCHAIN", status: "CONFIRMED", txHash: TX, ledger: 321 }]);
    expect(p.receipt?.json).toMatchObject({ rail: "pool-wallet", onchain: { txHash: TX, ledger: 321, nullifierHash: nullifier } });
    expect((await prisma.notification.findFirstOrThrow({ where: { paymentId } })).claimedAt).not.toBeNull();
    // Nothing is left for the next pass, and the recipient cannot claim again.
    await expect(settleUnfinishedWalletClaims()).resolves.toEqual({ checked: 0, settled: 0 });
    await expect(claim(WALLET)).rejects.toMatchObject({ status: 409 });
  });

  it.each([
    ["failed on-chain", () => horizon({ successful: false, ledger: 321, envelope_xdr: envelope() })],
    ["is not known to the network", () => horizon({}, 404)],
    ["cannot be looked up", () => horizon({}, 503)],
    ["cannot be looked up (no answer)", () => fetchMock.mockRejectedValue(new Error("ECONNRESET"))],
    ["is a call to another contract", () => applied(envelope({ contractId: "CDIKKMLDGIFZQ4ZIQ674FHYTQ2PW6IQDGAGFIFZZUWEXAYZTLZ7PI25H" }))],
    ["is not a withdraw", () => applied(envelope({ fn: "deposit" }))],
  ])("leaves the claim open when the transaction %s", async (_name, answer) => {
    await unconfirmed(WALLET);
    answer();
    await expect(settleUnfinishedWalletClaims()).resolves.toEqual({ checked: 1, settled: 0 });
    expect(await load()).toMatchObject({ status: "PENDING", poolNullifierHash: null, receipt: null, legs: [{ status: "PENDING", txHash: TX }] });
  });

  it("leaves bank claims alone: their payout still has to be made", async () => {
    await unconfirmed(BANK);
    applied();
    await expect(settleUnfinishedWalletClaims()).resolves.toEqual({ checked: 0, settled: 0 });
    expect((await load()).status).toBe("PENDING");
  });

  it("does not touch a claim the recipient finished during the lookup", async () => {
    await unconfirmed(WALLET);
    appliedInLedger.mockResolvedValue(321);
    const xdr = envelope();
    fetchMock.mockImplementation(async () => {
      await claim(WALLET);
      return Response.json({ successful: true, ledger: 999, envelope_xdr: xdr });
    });
    await expect(settleUnfinishedWalletClaims()).resolves.toEqual({ checked: 1, settled: 0 });
    expect((await load()).legs).toMatchObject([{ status: "CONFIRMED", ledger: 321 }]);
  });

  it("does not settle as a wallet claim one that became a bank claim during the lookup", async () => {
    await unconfirmed(WALLET);
    appliedInLedger.mockResolvedValue(null);
    const xdr = envelope();
    fetchMock.mockImplementation(async () => {
      await unconfirmed(BANK, "b".repeat(64));
      return Response.json({ successful: true, ledger: 321, envelope_xdr: xdr });
    });
    await expect(settleUnfinishedWalletClaims()).resolves.toEqual({ checked: 1, settled: 0 });
    expect(await load()).toMatchObject({ status: "PENDING", payoutMethod: "POOL_BANK", poolNullifierHash: null });
  });

  it("settles once when a recipient retries at the same moment", async () => {
    await unconfirmed(WALLET);
    applied();
    appliedInLedger.mockResolvedValue(321);
    await Promise.allSettled([settleUnfinishedWalletClaims(), claim(WALLET)]);
    expect(await load()).toMatchObject({ status: "SETTLED", poolNullifierHash: nullifier, legs: [{ status: "CONFIRMED", txHash: TX, ledger: 321 }] });
    expect(createRailWithdraw).toHaveBeenCalledOnce(); // only the first, unconfirmed attempt
  });
});
