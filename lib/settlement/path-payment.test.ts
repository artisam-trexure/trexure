import { describe, it, expect, vi } from "vitest";
import strictSendXlmUsdc from "./__fixtures__/strict-send-xlm-usdc.json";
import strictReceiveXlmUsdc from "./__fixtures__/strict-receive-xlm-usdc.json";
import {
  HorizonQuoteError,
  impliedRate,
  NoPathError,
  quoteStrictReceive,
  quoteStrictSend,
  toStroops,
} from "./path-payment";
import { InvalidAssetError, parseAsset, assetToString } from "./assets";

// Recorded from horizon-testnet.stellar.org on 22 Dec 2026 (no network in CI).
const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const USDC = `USDC:${USDC_ISSUER}`;
const HORIZON = "https://horizon.test";

const respond = (body: unknown, status = 200) =>
  vi.fn(async (_url: string | URL | Request) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );

const calledUrl = (f: ReturnType<typeof respond>) => new URL(String(f.mock.calls[0]![0]));

describe("quoteStrictSend (#286)", () => {
  it("returns the path, expected amount and implied rate for XLM → USDC", async () => {
    const fetchImpl = respond(strictSendXlmUsdc);
    const q = await quoteStrictSend(
      { sendAsset: "native", sendAmount: "100", destAsset: USDC },
      { horizonUrl: HORIZON, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(q).toEqual({
      mode: "strict-send",
      sendAsset: { type: "native" },
      destAsset: { type: "credit_alphanum4", code: "USDC", issuer: USDC_ISSUER },
      sendAmount: "100.0000000",
      destAmount: "215.6044665",
      path: [],
      rate: "2.1560446",
    });
    const url = calledUrl(fetchImpl);
    expect(url.pathname).toBe("/paths/strict-send");
    expect(url.searchParams.get("source_asset_type")).toBe("native");
    expect(url.searchParams.get("source_amount")).toBe("100");
    expect(url.searchParams.get("destination_assets")).toBe(USDC);
  });

  it("picks the path that delivers the most and decodes intermediate hops", async () => {
    const hop = { asset_type: "credit_alphanum4", asset_code: "EURC", asset_issuer: USDC_ISSUER };
    const base = strictSendXlmUsdc._embedded.records[0]!;
    const fetchImpl = respond({
      _embedded: {
        records: [
          { ...base, destination_amount: "200.0000000" },
          { ...base, destination_amount: "220.5000000", path: [hop] },
          { ...base, destination_amount: "210.0000000" },
        ],
      },
    });
    const q = await quoteStrictSend(
      { sendAsset: "native", sendAmount: "100", destAsset: USDC },
      { horizonUrl: HORIZON, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(q.destAmount).toBe("220.5000000");
    expect(q.path).toEqual([{ type: "credit_alphanum4", code: "EURC", issuer: USDC_ISSUER }]);
  });

  it("throws a clear NoPathError when the exchange has no path", async () => {
    const fetchImpl = respond({ _embedded: { records: [] } });
    const p = quoteStrictSend(
      { sendAsset: "native", sendAmount: "100", destAsset: USDC },
      { horizonUrl: HORIZON, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    await expect(p).rejects.toBeInstanceOf(NoPathError);
    await expect(p).rejects.toMatchObject({ status: 422, title: "No exchange path" });
    await expect(p).rejects.toThrow("Stellar's exchange cannot convert 100.00 XLM to USDC right now, so nothing was sent.");
  });

  it("rejects an invalid asset before calling Horizon", async () => {
    const fetchImpl = respond({});
    await expect(
      quoteStrictSend(
        { sendAsset: "native", sendAmount: "100", destAsset: "USDC:GBADISSUER" },
        { horizonUrl: HORIZON, fetchImpl: fetchImpl as unknown as typeof fetch },
      ),
    ).rejects.toBeInstanceOf(InvalidAssetError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects a malformed amount before calling Horizon", async () => {
    const fetchImpl = respond({});
    await expect(
      quoteStrictSend(
        { sendAsset: "native", sendAmount: "1.12345678", destAsset: USDC },
        { horizonUrl: HORIZON, fetchImpl: fetchImpl as unknown as typeof fetch },
      ),
    ).rejects.toMatchObject({ status: 422, title: "Invalid amount" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("surfaces a Horizon error with its reason", async () => {
    const fetchImpl = respond(
      { status: 400, title: "Bad Request", extras: { reason: "destination_assets is invalid" } },
      400,
    );
    const p = quoteStrictSend(
      { sendAsset: "native", sendAmount: "100", destAsset: USDC },
      { horizonUrl: HORIZON, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    await expect(p).rejects.toBeInstanceOf(HorizonQuoteError);
    await expect(p).rejects.toThrow(/400: destination_assets is invalid/);
  });
});

describe("quote failures (#286)", () => {
  const args = { sendAsset: "native", sendAmount: "100", destAsset: USDC };
  const quote = (fetchImpl: unknown, over: Partial<typeof args> = {}) =>
    quoteStrictSend({ ...args, ...over }, { horizonUrl: HORIZON, fetchImpl: fetchImpl as typeof fetch });

  it("reports an unreachable Horizon as a 502 and sets a timeout", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit): Promise<Response> => {
      throw new TypeError("fetch failed");
    });
    const p = quote(fetchImpl);
    await expect(p).rejects.toBeInstanceOf(HorizonQuoteError);
    await expect(p).rejects.toMatchObject({ status: 502, message: "Could not reach Horizon: fetch failed" });
    expect(fetchImpl.mock.calls[0]![1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("reports a connection lost while reading the body as a 502", async () => {
    const body = new ReadableStream({ start: (c) => c.error(new Error("terminated")) });
    await expect(quote(vi.fn(async () => new Response(body)))).rejects.toMatchObject({
      name: "HorizonQuoteError", message: "Could not reach Horizon: terminated",
    });
  });

  it("does not report an unreadable 200 response as a missing path", async () => {
    await expect(quote(vi.fn(async () => new Response("<html>maintenance</html>")))).rejects.toBeInstanceOf(HorizonQuoteError);
    await expect(quote(respond({}))).rejects.toThrow(/200: unexpected response body/);
  });

  it("skips records with a zero amount and quotes from the rest", async () => {
    const base = strictSendXlmUsdc._embedded.records[0]!;
    const zero = { ...base, destination_amount: "0.0000000" };
    const q = await quote(respond({ _embedded: { records: [zero, base] } }));
    expect(q.destAmount).toBe("215.6044665");
    await expect(quote(respond({ _embedded: { records: [zero] } }))).rejects.toBeInstanceOf(NoPathError);
  });

  it("rejects an amount above Stellar's maximum before calling Horizon", async () => {
    const fetchImpl = respond({});
    await expect(quote(fetchImpl, { sendAmount: "922337203685.4775808" })).rejects.toMatchObject({
      status: 422, title: "Invalid amount",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(toStroops("922337203685.4775807")).toBe(9_223_372_036_854_775_807n);
  });
});

describe("quoteStrictReceive (#286)", () => {
  it("returns the cost in XLM to deliver exactly 10 USDC", async () => {
    const fetchImpl = respond(strictReceiveXlmUsdc);
    const q = await quoteStrictReceive(
      { sendAsset: "native", destAsset: USDC, destAmount: "10" },
      { horizonUrl: HORIZON, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(q.mode).toBe("strict-receive");
    expect(q.sendAmount).toBe("4.6381147");
    expect(q.destAmount).toBe("10.0000000");
    expect(q.rate).toBe("2.1560484");
    const url = calledUrl(fetchImpl);
    expect(url.pathname).toBe("/paths/strict-receive");
    expect(url.searchParams.get("source_assets")).toBe("native");
    expect(url.searchParams.get("destination_asset_type")).toBe("credit_alphanum4");
    expect(url.searchParams.get("destination_asset_code")).toBe("USDC");
    expect(url.searchParams.get("destination_asset_issuer")).toBe(USDC_ISSUER);
    expect(url.searchParams.get("destination_amount")).toBe("10");
  });

  it("picks the cheapest path", async () => {
    const base = strictReceiveXlmUsdc._embedded.records[0]!;
    const fetchImpl = respond({
      _embedded: {
        records: [
          { ...base, source_amount: "5.0000000" },
          { ...base, source_amount: "4.5000000" },
        ],
      },
    });
    const q = await quoteStrictReceive(
      { sendAsset: "native", destAsset: USDC, destAmount: "10" },
      { horizonUrl: HORIZON, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(q.sendAmount).toBe("4.5000000");
  });

  it("throws NoPathError when no path exists", async () => {
    const fetchImpl = respond({ _embedded: { records: [] } });
    await expect(
      quoteStrictReceive(
        { sendAsset: "native", destAsset: USDC, destAmount: "10" },
        { horizonUrl: HORIZON, fetchImpl: fetchImpl as unknown as typeof fetch },
      ),
    ).rejects.toBeInstanceOf(NoPathError);
  });
});

describe("asset helpers (#286)", () => {
  it("parses native, XLM and CODE:ISSUER", () => {
    expect(parseAsset("native")).toEqual({ type: "native" });
    expect(parseAsset("XLM")).toEqual({ type: "native" });
    expect(parseAsset(USDC)).toEqual({ type: "credit_alphanum4", code: "USDC", issuer: USDC_ISSUER });
    expect(parseAsset(`YIELDTOKEN:${USDC_ISSUER}`).type).toBe("credit_alphanum12");
    expect(assetToString(parseAsset(USDC))).toBe(USDC);
  });

  it("rejects malformed assets with a clear reason", () => {
    expect(() => parseAsset("USDC")).toThrow(InvalidAssetError);
    expect(() => parseAsset("USDC:GBADISSUER")).toThrow(/issuer is not a valid/);
    expect(() => parseAsset(`TOOLONGASSETCODE:${USDC_ISSUER}`)).toThrow(/1–12 letters or digits/);
    expect(() => parseAsset(`US-D:${USDC_ISSUER}`)).toThrow(InvalidAssetError);
  });

  it("converts amounts exactly", () => {
    expect(toStroops("1")).toBe(10_000_000n);
    expect(toStroops("0.0000001")).toBe(1n);
    expect(() => toStroops("0")).toThrow(/greater than zero/);
    expect(() => toStroops("-1")).toThrow(/positive decimal/);
    expect(impliedRate("4", "10")).toBe("2.5000000");
  });
});
