import { describe, it, expect, vi } from "vitest";
import { Keypair, Networks, TransactionBuilder, xdr, type Operation, type Transaction } from "@stellar/stellar-sdk";

const withSignerLock = vi.hoisted(() => vi.fn((_key: string, fn: () => Promise<unknown>) => fn()));
vi.mock("../stellar/signer-lock", () => ({ withSignerLock }));

import { NoPathError } from "./path-payment";
import {
  lookupPathPayment,
  PathPaymentOutcomeUnknownError,
  PathPaymentRejectedError,
  sendPathPaymentStrictSend,
  UnderDestMinError,
  UnderfundedError,
} from "./path-payment-send";

const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const USDC = `USDC:${ISSUER}`;
const HORIZON = "https://horizon.test";
const source = Keypair.random();
const destination = Keypair.random().publicKey();
const args = { source, sendAsset: "native", sendAmount: "10", destination, destAsset: USDC, destMin: "20.5" };

/** Transaction result XDR, as Horizon returns it. */
function resultXdr(payment: xdr.PathPaymentStrictSendResult): string {
  const ok = payment.switch().name === "pathPaymentStrictSendSuccess";
  const ops = [xdr.OperationResult.opInner(xdr.OperationResultTr.pathPaymentStrictSend(payment))];
  return txResultXdr(ok ? xdr.TransactionResultResult.txSuccess(ops) : xdr.TransactionResultResult.txFailed(ops));
}
const txResultXdr = (result: xdr.TransactionResultResult) =>
  new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString("100"),
    result,
    ext: new xdr.TransactionResultExt(0),
  }).toXDR("base64");

const delivered = (stroops: string) =>
  resultXdr(
    xdr.PathPaymentStrictSendResult.pathPaymentStrictSendSuccess(
      new xdr.PathPaymentStrictSendResultSuccess({
        offers: [],
        last: new xdr.SimplePaymentResult({
          destination: xdr.PublicKey.publicKeyTypeEd25519(Keypair.fromPublicKey(destination).rawPublicKey()),
          asset: xdr.Asset.assetTypeNative(),
          amount: xdr.Int64.fromString(stroops),
        }),
      }),
    ),
  );

/** 100 XLM, 7 spendable USDC (3 more in open offers); the reserve is 0.5 × (2 + 2). */
const ACCOUNT = {
  sequence: "41",
  subentry_count: 2,
  num_sponsoring: 0,
  num_sponsored: 0,
  balances: [
    { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER, balance: "10.0000000", selling_liabilities: "3.0000000" },
    { asset_type: "native", balance: "100.0000000", selling_liabilities: "0.0000000" },
  ],
};

type Reply = { status: number; body: unknown } | Error;
/** Mock Horizon: the account loads; `submit` answers the POST, `lookups` the GETs by hash. */
function horizon(submit: Reply, lookups: Reply[] = [], account: Reply = { status: 200, body: ACCOUNT }) {
  const answer = (r: Reply) => {
    if (r instanceof Error) throw r;
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), { status: r.status });
  };
  return vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/accounts/")) return answer(account);
    if (init?.method === "POST") return answer(submit);
    return answer(lookups.shift() ?? { status: 404, body: {} });
  });
}
const send = (fetchImpl: ReturnType<typeof horizon>, over: Partial<typeof args> = {}) =>
  sendPathPaymentStrictSend(
    { ...args, ...over },
    { horizonUrl: HORIZON, fetchImpl: fetchImpl as unknown as typeof fetch, pollIntervalMs: 0 },
  );
const posts = (f: ReturnType<typeof horizon>) => f.mock.calls.filter(([, init]) => init?.method === "POST");
const refused = (payment: xdr.PathPaymentStrictSendResult): Reply => ({
  status: 400,
  body: { title: "Transaction Failed", extras: { result_xdr: resultXdr(payment) } },
});

describe("sendPathPaymentStrictSend (#290)", () => {
  it("submits a signed testnet strict-send and returns what actually arrived", async () => {
    const hop = { type: "credit_alphanum4" as const, code: "EURC", issuer: ISSUER };
    const fetchImpl = horizon({ status: 200, body: { ledger: 4_950_000, result_xdr: delivered("211794063") } });
    const result = await sendPathPaymentStrictSend(
      { ...args, path: [hop] },
      { horizonUrl: `${HORIZON}/`, fetchImpl: fetchImpl as unknown as typeof fetch },
    );

    const [url, init] = posts(fetchImpl)[0]!;
    expect(url).toBe(`${HORIZON}/transactions`);
    const envelope = new URLSearchParams(String(init!.body)).get("tx")!;
    const tx = TransactionBuilder.fromXDR(envelope, Networks.TESTNET);
    expect(result).toEqual({
      txHash: tx.hash().toString("hex"),
      ledger: 4_950_000,
      sentAmount: "10.0000000",
      receivedAmount: "21.1794063",
    });
    expect(source.verify(tx.hash(), tx.signatures[0]!.signature())).toBe(true);
    const op = tx.operations[0] as Operation.PathPaymentStrictSend;
    expect(op).toMatchObject({
      type: "pathPaymentStrictSend", sendAmount: "10.0000000", destMin: "20.5000000", destination,
    });
    expect(op.sendAsset.isNative()).toBe(true);
    expect(op.destAsset.toString()).toBe(USDC);
    expect(op.path.map(String)).toEqual([`EURC:${ISSUER}`]);
  });

  it("maps 'no path' to NoPathError", async () => {
    const f = horizon(refused(xdr.PathPaymentStrictSendResult.pathPaymentStrictSendTooFewOffers()));
    await expect(send(f)).rejects.toBeInstanceOf(NoPathError);
  });

  it("refuses an amount the source cannot cover before submitting", async () => {
    const ok = { status: 200, body: { ledger: 1, result_xdr: delivered("1") } };
    // XLM: 100 less 2 reserve less the 0.00001 fee.
    await expect(send(horizon(ok), { sendAmount: "97.99999" })).resolves.toMatchObject({ ledger: 1 });
    const xlm = horizon(ok);
    await expect(send(xlm, { sendAmount: "97.9999901" })).rejects.toBeInstanceOf(UnderfundedError);
    expect(posts(xlm)).toHaveLength(0);
    // USDC: amounts in open offers are not spendable, and no trustline means nothing is.
    await expect(send(horizon(ok), { sendAsset: USDC, sendAmount: "7" })).resolves.toMatchObject({ ledger: 1 });
    await expect(send(horizon(ok), { sendAsset: USDC, sendAmount: "7.0000001" })).rejects.toBeInstanceOf(UnderfundedError);
    await expect(send(horizon(ok), { sendAsset: `EURC:${ISSUER}` })).rejects.toBeInstanceOf(UnderfundedError);
  });

  it("lets an issuer send its own asset", async () => {
    const f = horizon({ status: 200, body: { ledger: 1, result_xdr: delivered("1") } });
    await expect(send(f, { sendAsset: `TEST:${source.publicKey()}` })).resolves.toMatchObject({ ledger: 1 });
  });

  it("maps the network's underfunded codes to UnderfundedError", async () => {
    const op = horizon(refused(xdr.PathPaymentStrictSendResult.pathPaymentStrictSendUnderfunded()));
    await expect(send(op)).rejects.toBeInstanceOf(UnderfundedError);
    const fee = horizon({
      status: 400,
      body: { extras: { result_xdr: txResultXdr(xdr.TransactionResultResult.txInsufficientBalance()) } },
    });
    await expect(send(fee)).rejects.toMatchObject({ name: "UnderfundedError", status: 422 });
  });

  it("maps op_under_dest_min to UnderDestMinError", async () => {
    const f = horizon(refused(xdr.PathPaymentStrictSendResult.pathPaymentStrictSendUnderDestmin()));
    const p = send(f);
    await expect(p).rejects.toBeInstanceOf(UnderDestMinError);
    await expect(p).rejects.toMatchObject({ txHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    await expect(p).rejects.toThrow("The exchange would deliver less than 20.50 USDC, so nothing was sent.");
  });

  it("keeps the network's code for any other refusal", async () => {
    const f = horizon(refused(xdr.PathPaymentStrictSendResult.pathPaymentStrictSendNoTrust()));
    await expect(send(f)).rejects.toMatchObject({
      name: "PathPaymentRejectedError", code: "pathPaymentStrictSendNoTrust",
    });
    await expect(send(horizon({ status: 429, body: { title: "Rate Limit Exceeded" } }))).rejects.toMatchObject({
      code: "Rate Limit Exceeded",
    });
  });

  it("rejects bad input and a missing source account without submitting", async () => {
    const f = horizon({ status: 200, body: {} });
    await expect(send(f, { destination: "GBAD" })).rejects.toMatchObject({ title: "Invalid destination" });
    await expect(send(f, { destMin: "0" })).rejects.toMatchObject({ title: "Invalid amount" });
    expect(f).not.toHaveBeenCalled();

    const missing = horizon({ status: 200, body: {} }, [], { status: 404, body: {} });
    await expect(send(missing)).rejects.toBeInstanceOf(PathPaymentRejectedError);
    expect(posts(missing)).toHaveLength(0);
  });
});

describe("unclear submissions (#290)", () => {
  const applied = { status: 200, body: { ledger: 7, result_xdr: delivered("211794063") } };

  it.each([
    ["a 504", { status: 504, body: "<html>timeout</html>" }],
    ["a lost connection", new TypeError("fetch failed")],
    ["an unreadable 200", { status: 200, body: "<html>" }],
  ] as Array<[string, Reply]>)("looks the transaction up by hash after %s and never resubmits", async (_n, reply) => {
    const f = horizon(reply, [{ status: 404, body: {} }, applied]);
    await expect(send(f)).resolves.toMatchObject({ ledger: 7, receivedAmount: "21.1794063" });
    expect(posts(f)).toHaveLength(1);
  });

  it("reports a failure found by hash with its typed error", async () => {
    const failed = resultXdr(xdr.PathPaymentStrictSendResult.pathPaymentStrictSendUnderDestmin());
    const f = horizon({ status: 504, body: {} }, [{ status: 200, body: { ledger: 7, result_xdr: failed } }]);
    await expect(send(f)).rejects.toBeInstanceOf(UnderDestMinError);
  });

  it("treats an unreadable result as unknown, not as a refusal", async () => {
    const f = horizon({ status: 200, body: { ledger: 7, result_xdr: "AAAA" } });
    await expect(send(f)).rejects.toBeInstanceOf(PathPaymentOutcomeUnknownError);
  });

  it("keeps looking past the transaction's validity before reporting it unknown, with the hash", async () => {
    vi.useFakeTimers();
    try {
      // An immediate 503: none of the validity is used up by waiting for the submission.
      const f = horizon({ status: 503, body: {} });
      let lastLookup = 0;
      const timed = (async (url: string, init?: RequestInit) => {
        if (url.includes("/transactions/")) lastLookup = Date.now();
        return f(url, init);
      }) as unknown as typeof fetch;
      const pending = sendPathPaymentStrictSend(args, { horizonUrl: HORIZON, fetchImpl: timed }).catch((e: unknown) => e);
      await vi.runAllTimersAsync();
      const err = await pending;

      expect(err).toBeInstanceOf(PathPaymentOutcomeUnknownError);
      expect(posts(f)).toHaveLength(1);
      const envelope = new URLSearchParams(String(posts(f)[0]![1]!.body)).get("tx")!;
      const tx = TransactionBuilder.fromXDR(envelope, Networks.TESTNET) as Transaction;
      expect((err as PathPaymentOutcomeUnknownError).txHash).toBe(tx.hash().toString("hex"));
      expect(lastLookup).toBeGreaterThan(Number(tx.timeBounds!.maxTime) * 1000);
    } finally {
      vi.useRealTimers();
    }
  });
});

it("reads the sequence number and sends only while it holds the source account's lock", async () => {
  withSignerLock.mockClear().mockRejectedValueOnce(new Error("busy"));
  const fetchImpl = horizon({ status: 200, body: {} });
  await expect(send(fetchImpl)).rejects.toThrow("busy");
  expect(withSignerLock).toHaveBeenCalledWith(source.publicKey(), expect.any(Function));
  expect(fetchImpl).not.toHaveBeenCalled();
});

describe("lookupPathPayment (#322)", () => {
  const sentBefore = new Date("2026-12-29T01:00:00Z");
  /** Horizon whose newest ledger closed `secondsLater` after `sentBefore`. */
  const lookup = (tx: Reply, secondsLater = 61) =>
    lookupPathPayment("ab12", sentBefore, {
      horizonUrl: `${HORIZON}/`,
      fetchImpl: (async (url: string) => {
        const closed_at = new Date(sentBefore.getTime() + secondsLater * 1000).toISOString();
        const reply = url.startsWith(`${HORIZON}/ledgers?`)
          ? { status: 200, body: { _embedded: { records: [{ closed_at }] } } }
          : tx;
        if (reply instanceof Error) throw reply;
        return new Response(JSON.stringify(reply.body), { status: reply.status });
      }) as unknown as typeof fetch,
    });

  it("reports an applied payment with what arrived", async () => {
    const tx = { status: 200, body: { ledger: 7, result_xdr: delivered("211794063") } };
    await expect(lookup(tx)).resolves.toEqual({ status: "applied", ledger: 7, receivedAmount: "21.1794063" });
  });

  it("reports one the network refused", async () => {
    const result_xdr = resultXdr(xdr.PathPaymentStrictSendResult.pathPaymentStrictSendUnderDestmin());
    await expect(lookup({ status: 200, body: { ledger: 7, result_xdr } })).resolves.toEqual({
      status: "failed", reason: "pathPaymentStrictSendUnderDestmin",
    });
  });

  it("takes 'not found' as failed only after the transaction has expired on the network", async () => {
    await expect(lookup({ status: 404, body: {} })).resolves.toEqual({ status: "failed", reason: "expired" });
    await expect(lookup({ status: 404, body: {} }, 59)).resolves.toEqual({ status: "unavailable" });
  });

  it.each([["a 503", { status: 503, body: {} }], ["no connection", new TypeError("fetch failed")]] as Array<[string, Reply]>)(
    "decides nothing after %s",
    async (_n, reply) => expect(lookup(reply)).resolves.toEqual({ status: "unavailable" }),
  );
});

describe("beforeSubmit (#322)", () => {
  const horizonLog = (log: string[]) =>
    (async (url: string, init?: RequestInit) => {
      log.push(init?.method === "POST" ? "submit" : "read");
      return url.endsWith("/transactions")
        ? new Response(JSON.stringify({ ledger: 7, result_xdr: delivered("211794063") }))
        : new Response(JSON.stringify({ sequence: "1", balances: [{ asset_type: "native", balance: "100.0000000" }] }));
    }) as unknown as typeof fetch;

  it("gets the hash of the transaction before it is submitted", async () => {
    const log: string[] = [];
    let hash = "";
    const result = await sendPathPaymentStrictSend(args, {
      horizonUrl: HORIZON, fetchImpl: horizonLog(log),
      beforeSubmit: async (h) => { hash = h; log.push("saved"); },
    });
    expect(log).toEqual(["read", "saved", "submit"]);
    expect(result.txHash).toBe(hash);
  });

  it("sends nothing when it fails", async () => {
    const log: string[] = [];
    const p = sendPathPaymentStrictSend(args, {
      horizonUrl: HORIZON, fetchImpl: horizonLog(log),
      beforeSubmit: async () => { throw new Error("database down"); },
    });
    await expect(p).rejects.toThrow("database down");
    expect(log).toEqual(["read"]);
  });
});
