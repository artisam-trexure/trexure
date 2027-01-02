import { describe, it, expect, vi } from "vitest";

import { TrexureClient, TrexureApiError, type CreatePaymentInput } from "./trexure";

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A `fetch`-typed mock so `.mock.calls` are typed as `[input, init?]`. */
const fetchMock = (impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) =>
  vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(impl);

describe("TrexureClient", () => {
  it("requires an apiKey", () => {
    expect(() => new TrexureClient({ apiKey: "" })).toThrow(/apiKey/);
  });

  it("getReceipt sends a Bearer key to the right URL and returns the parsed receipt", async () => {
    const receipt = { id: "rcpt_1", paymentId: "pay_1", status: "settled" };
    const f = fetchMock(async () => jsonResponse(receipt));
    const client = new TrexureClient({ apiKey: "sk_live_x", baseUrl: "https://api.example.com/", fetch: f });

    const out = await client.getReceipt("pay_1");

    expect(out).toEqual(receipt);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("https://api.example.com/api/payments/pay_1/receipt"); // trailing slash trimmed
    expect(init?.headers).toMatchObject({ authorization: "Bearer sk_live_x" });
  });

  it("url-encodes the payment id", async () => {
    const f = fetchMock(async () => jsonResponse({}));
    const client = new TrexureClient({ apiKey: "k", fetch: f });
    await client.getReceipt("pay/../secret");
    expect(String(f.mock.calls[0]![0])).toContain("/api/payments/pay%2F..%2Fsecret/receipt");
  });

  it("throws TrexureApiError with status + problem detail on non-2xx", async () => {
    const f = fetchMock(async () =>
      jsonResponse({ title: "Too Many Requests", status: 429, detail: "Rate limit exceeded" }, 429),
    );
    const client = new TrexureClient({ apiKey: "k", fetch: f });

    await expect(client.getReceipt("pay_1")).rejects.toBeInstanceOf(TrexureApiError);
    await expect(client.getReceipt("pay_1")).rejects.toMatchObject({
      status: 429,
      detail: "Rate limit exceeded",
    });
  });

  it("still throws on a non-JSON error body (no detail)", async () => {
    const f = fetchMock(async () => new Response("nope", { status: 500 }));
    const client = new TrexureClient({ apiKey: "k", fetch: f });
    await expect(client.getReceipt("pay_1")).rejects.toMatchObject({ status: 500, detail: undefined });
  });

  it("createPayment POSTs JSON with the key + optional Idempotency-Key", async () => {
    const created = { id: "pay_9", status: "PENDING" };
    const f = fetchMock(async () => jsonResponse(created, 201));
    const client = new TrexureClient({ apiKey: "k", baseUrl: "https://api.example.com", fetch: f });

    const input: CreatePaymentInput = {
      recipientRef: "Acme",
      amount: "1500.00",
      sourceAsset: "USDC",
      targetCurrency: "PHP",
      anchorId: "anchor_1",
    };
    const out = await client.createPayment(input, { idempotencyKey: "idem-1" });

    expect(out).toEqual(created);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("https://api.example.com/api/payments");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({
      authorization: "Bearer k",
      "content-type": "application/json",
      "idempotency-key": "idem-1",
    });
    expect(JSON.parse(String(init?.body))).toEqual(input);
  });

  it("listPayments GETs with query params (dropping undefined/empty)", async () => {
    const page = { items: [], nextCursor: null };
    const f = fetchMock(async () => jsonResponse(page));
    const client = new TrexureClient({ apiKey: "k", baseUrl: "https://api.example.com", fetch: f });

    const out = await client.listPayments({ status: "SETTLED", limit: 50, corridor: undefined });

    expect(out).toEqual(page);
    const [url, init] = f.mock.calls[0]!;
    expect(init?.method).toBe("GET");
    const u = new URL(String(url));
    expect(u.pathname).toBe("/api/payments");
    expect(u.searchParams.get("status")).toBe("SETTLED");
    expect(u.searchParams.get("limit")).toBe("50");
    expect(u.searchParams.has("corridor")).toBe(false); // undefined dropped
  });

  it("listPayments with no query hits the bare path", async () => {
    const f = fetchMock(async () => jsonResponse({}));
    const client = new TrexureClient({ apiKey: "k", baseUrl: "https://api.example.com", fetch: f });
    await client.listPayments();
    expect(String(f.mock.calls[0]![0])).toBe("https://api.example.com/api/payments");
  });

  it("surfaces a non-2xx create as TrexureApiError", async () => {
    const f = fetchMock(async () => jsonResponse({ title: "Invalid payment", status: 422, detail: "amount required" }, 422));
    const client = new TrexureClient({ apiKey: "k", fetch: f });
    await expect(
      client.createPayment({ recipientRef: "x", amount: "0", sourceAsset: "USDC", targetCurrency: "PHP", anchorId: "a" }),
    ).rejects.toMatchObject({ status: 422, detail: "amount required" });
  });
});
