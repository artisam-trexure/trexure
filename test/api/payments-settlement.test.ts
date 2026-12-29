import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A USDC payment through POST /api/payments with a real database (#322):
 * a refused swap leaves nothing, and once money has moved the payment is always
 * kept and its Idempotency-Key never pays twice.
 */
const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const h = vi.hoisted(() => ({
  redis: new Map<string, string>(),
  tenantId: "",
  quote: vi.fn(),
  send: vi.fn(),
  record: vi.fn(),
  queueAdd: vi.fn(),
}));

vi.mock("../../lib/env", async (original) => {
  const { env } = await original<typeof import("../../lib/env")>();
  return {
    env: {
      ...env,
      ENABLE_NEW_PAYMENTS: true,
      ENABLE_YIELD: false,
      ENABLE_USDC_SETTLEMENT: true,
      SETTLEMENT_ACCOUNT: "GAVWORJ3MNW6W6CQ7MDQMPWZCVSXVPSC7ANWK4SB6VVA3H3L5FSHCPCU",
    },
  };
});
vi.mock("../../lib/auth/session", () => ({ getSessionUser: async () => ({ id: "u1", tenantId: h.tenantId, role: "FINANCE" }) }));
vi.mock("../../lib/auth/csrf", () => ({ assertCsrf: vi.fn() }));
vi.mock("../../lib/analytics", () => ({ track: vi.fn() }));
vi.mock("../../lib/zk", () => ({
  shield: async () => ({
    encryptedPayload: Buffer.from("enc"), payloadNonce: Buffer.from("noncenonce12"), proofHash: "a".repeat(64),
  }),
}));
vi.mock("../../lib/stellar/client", () => ({ buildAndSubmitPrivatePayment: h.record }));
vi.mock("../../lib/settlement/trustline", () => ({ assertCanReceive: vi.fn() }));
vi.mock("../../lib/settlement/path-payment", async (original) => ({
  ...(await original<typeof import("../../lib/settlement/path-payment")>()),
  quoteStrictReceive: h.quote,
}));
vi.mock("../../lib/settlement/path-payment-send", async (original) => ({
  ...(await original<typeof import("../../lib/settlement/path-payment-send")>()),
  sendPathPaymentStrictSend: h.send,
}));
vi.mock("../../lib/queue", () => ({
  QUEUE: { WATCH_ONCHAIN: "watch-onchain", RECONCILE: "reconcile" },
  watchOnchainQueue: { add: h.queueAdd },
  reconcileQueue: { add: vi.fn() },
  redisConnection: {
    get: async (k: string) => h.redis.get(k) ?? null,
    set: async (k: string, v: string, ...args: unknown[]) => {
      if (args.includes("NX") && h.redis.has(k)) return null;
      h.redis.set(k, v);
      return "OK";
    },
    del: async (k: string) => Number(h.redis.delete(k)),
  },
}));

import { POST } from "../../app/api/payments/route";
import { NoPathError } from "../../lib/settlement/path-payment";
import {
  PathPaymentOutcomeUnknownError,
  UnderDestMinError,
  UnderfundedError,
} from "../../lib/settlement/path-payment-send";
import { TransactionOutcomeUnknownError } from "../../lib/stellar/submit";
import { prismaForTest, resetDb, seedTenant } from "../helpers/db";

const native = { type: "native" as const };
const usdc = { type: "credit_alphanum4" as const, code: "USDC", issuer: ISSUER };

const pay = (over: Record<string, string> = {}) =>
  POST(
    new Request("http://localhost/api/payments", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "k1" },
      body: JSON.stringify({
        recipientRef: "rcp_1", amount: "100.00", sourceAsset: "USDC", targetCurrency: "PHP", anchorId: "a1", ...over,
      }),
    }),
  );
const counts = async () => ({
  payments: await prismaForTest.payment.count(),
  legs: await prismaForTest.paymentLeg.count(),
  settlements: await prismaForTest.paymentSettlement.count(),
});
/** Signed (so the payment is saved), submitted, and then this. */
const sentThen = (txHash: string, err: Error) => async (_args: unknown, opts: { beforeSubmit: (h: string) => Promise<void> }) => {
  await opts.beforeSubmit(txHash);
  throw err;
};
const saved = () => prismaForTest.payment.findFirstOrThrow({ include: { legs: true, settlement: true } });

beforeEach(async () => {
  await resetDb();
  h.redis.clear();
  vi.resetAllMocks();
  h.tenantId = (await seedTenant("Acme")).tenantId;
  h.quote.mockResolvedValue({
    mode: "strict-receive", sendAsset: native, destAsset: usdc,
    sendAmount: "46.0000000", destAmount: "100.0000000", path: [], rate: "2.1739130",
  });
  h.send.mockImplementation(async (_args, opts) => {
    await opts.beforeSubmit("swap1");
    return { txHash: "swap1", ledger: 9, sentAmount: "46.0000000", receivedAmount: "99.5000000" };
  });
  h.record.mockResolvedValue({ txHash: "rec1", ledger: 10, contractId: "CC" });
  h.queueAdd.mockResolvedValue({});
});

describe("a refused swap leaves nothing (#322)", () => {
  it.each([
    [
      "below the minimum",
      () => h.send.mockImplementationOnce(sentThen("refused1", new UnderDestMinError(usdc, "99.0000000", "refused1"))),
      "The exchange would deliver less than 99.00 USDC, so nothing was sent.",
    ],
    [
      "no path",
      () => h.quote.mockRejectedValueOnce(new NoPathError(native, usdc, "100.00", "strict-receive")),
      "Stellar's exchange cannot convert XLM to 100.00 USDC right now, so nothing was sent.",
    ],
    [
      "insufficient balance",
      () => h.send.mockRejectedValueOnce(new UnderfundedError("GOPERATOR", native, "46.0000000")),
      "The paying account cannot cover 46.00 XLM, so nothing was sent.",
    ],
  ])("%s: no rows, no contract call, and the same key works again", async (_name, refuse, detail) => {
    refuse();
    const res = await pay();
    expect(res.status).toBe(422);
    expect((await res.json()).detail).toBe(detail);
    expect(await counts()).toEqual({ payments: 0, legs: 0, settlements: 0 });
    expect(h.record).not.toHaveBeenCalled();
    expect(h.queueAdd).not.toHaveBeenCalled();

    expect((await pay()).status).toBe(201);
    expect(await counts()).toEqual({ payments: 1, legs: 1, settlements: 1 });
  });
});

describe("once money may have moved, the payment is kept and never paid again (#322)", () => {
  /** Create, then repeat with the same key: one swap, one payment, the same id. */
  async function createTwice() {
    const first = await pay();
    expect(first.status).toBe(201);
    const { id } = await first.json();
    const again = await pay();
    expect(again.status).toBe(200);
    expect((await again.json()).id).toBe(id);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.queueAdd).toHaveBeenCalledExactlyOnceWith("watch-onchain", { paymentId: id });
    return saved();
  }

  it("after a success", async () => {
    const p = await createTwice();
    expect(p.settlement).toMatchObject({ status: "CONFIRMED", txHash: "swap1" });
    expect(p.legs[0]).toMatchObject({ txHash: "rec1", ledger: 10 });
  });

  it("and the same key with a different amount is refused, not answered with the first payment", async () => {
    await pay();
    const other = await pay({ amount: "50.00" });
    expect(other.status).toBe(422);
    expect((await other.json()).detail).toMatch(/different details.*no new payment/);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(await counts()).toEqual({ payments: 1, legs: 1, settlements: 1 });
  });

  it("when the record call fails", async () => {
    h.record.mockRejectedValue(new Error("shielded_transfer failed on-chain"));
    const p = await createTwice();
    expect(p).toMatchObject({ status: "PENDING", settlement: { status: "CONFIRMED", txHash: "swap1" } });
    expect(p.legs[0]).toMatchObject({ status: "PENDING", txHash: null, ledger: null });
  });

  it("when the record call is unclear", async () => {
    h.record.mockRejectedValue(new TransactionOutcomeUnknownError("rec?"));
    const p = await createTwice();
    expect(p.legs[0]).toMatchObject({ status: "PENDING", txHash: "rec?", ledger: null });
  });

  it("when the swap's outcome is unclear, without recording it", async () => {
    h.send.mockImplementation(sentThen("swap?", new PathPaymentOutcomeUnknownError("swap?")));
    const p = await createTwice();
    expect(p).toMatchObject({
      status: "PENDING", settlement: { status: "PENDING", txHash: "swap?", ledger: null, amountReceived: null },
    });
    expect(h.record).not.toHaveBeenCalled();
  });

  it("when the watcher job cannot be queued", async () => {
    h.queueAdd.mockRejectedValue(new Error("redis down"));
    await createTwice();
  });

  it("when the process dies right after the swap: the payment is there, and the same key does not pay again", async () => {
    h.send.mockImplementation(async (_args, opts) => {
      await opts.beforeSubmit("swap1");
      return new Promise(() => {}); // sent, and this process never gets any further
    });
    void pay();
    await vi.waitFor(async () => expect(await counts()).toEqual({ payments: 1, legs: 1, settlements: 1 }));
    // What the worker needs to finish it.
    expect(await saved()).toMatchObject({
      status: "PENDING", proofHash: "a".repeat(64),
      settlement: { status: "PENDING", txHash: "swap1" }, legs: [{ status: "PENDING", txHash: null }],
    });
    expect((await pay()).status).toBe(409);
    expect(h.send).toHaveBeenCalledTimes(1);
  });
});

it("sends nothing when the payment cannot be saved first, and the same key works again (#322)", async () => {
  // The hash is unique, so an existing settlement with it makes the save fail.
  await pay();
  h.redis.clear();
  const submitted = vi.fn();
  const sendAs = (txHash: string) => h.send.mockImplementationOnce(async (_args, opts) => {
    await opts.beforeSubmit(txHash);
    submitted();
    return { txHash, ledger: 9, sentAmount: "46.0000000", receivedAmount: "99.5000000" };
  });
  sendAs("swap1");
  expect((await pay()).status).toBe(500);
  expect(submitted).not.toHaveBeenCalled();
  sendAs("swap2");
  expect((await pay()).status).toBe(201);
  expect(submitted).toHaveBeenCalledTimes(1);
  expect((await counts()).payments).toBe(2);
});
