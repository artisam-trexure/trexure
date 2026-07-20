import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  findMany: vi.fn(),
  update: vi.fn(),
  aesDecrypt: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ prisma: { webhookEndpoint: { findMany: h.findMany, update: h.update } } }));
vi.mock("@/lib/env", () => ({ env: { APP_URL: "https://app.trexure.xyz" } }));
vi.mock("@/lib/crypto/aes", () => ({ aesDecrypt: h.aesDecrypt }));
vi.mock("@/lib/log", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

// outbound/verify are REAL so the signature is genuinely produced + verifiable.
import { deliverSettlementWebhooks } from "./deliver";
import { verifyHmac } from "./verify";

const SECRET = "whsec_test-secret";
const endpoint = () => ({
  id: "we_1",
  url: "https://partner.example.com/hook",
  secretCiphertext: new Uint8Array([1, 2, 3]),
  secretNonce: new Uint8Array([4, 5, 6]),
});
const fetchMock = vi.fn();

beforeEach(() => {
  Object.values(h).forEach((fn) => fn.mockReset());
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  h.aesDecrypt.mockReturnValue(Buffer.from(SECRET, "utf8"));
  h.update.mockResolvedValue({});
});

const input = { paymentId: "pay_1", tenantId: "t1", status: "SETTLED" };

describe("deliverSettlementWebhooks (#206)", () => {
  it("no-ops (no fetch) when the tenant has no active endpoints", async () => {
    h.findMany.mockResolvedValue([]);
    await deliverSettlementWebhooks(input);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("POSTs a signed event the partner can verify, and stamps lastDeliveryAt", async () => {
    h.findMany.mockResolvedValue([endpoint()]);
    fetchMock.mockResolvedValue({ ok: true, status: 200 });

    await deliverSettlementWebhooks(input, { baseDelayMs: 0 });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://partner.example.com/hook");
    expect(init.method).toBe("POST");
    const sig = init.headers["x-trexure-signature"];
    // The body is signed with the endpoint's (decrypted) secret.
    expect(verifyHmac(init.body, sig, SECRET)).toBe(true);
    const event = JSON.parse(init.body);
    expect(event).toMatchObject({
      type: "payment.settled",
      data: { paymentId: "pay_1", status: "SETTLED", receiptUrl: "https://app.trexure.xyz/api/payments/pay_1/receipt" },
    });
    expect(h.update).toHaveBeenCalledWith({ where: { id: "we_1" }, data: { lastDeliveryAt: expect.any(Date) } });
  });

  it("retries a failed attempt, then succeeds", async () => {
    h.findMany.mockResolvedValue([endpoint()]);
    fetchMock.mockRejectedValueOnce(new Error("ECONNRESET")).mockResolvedValueOnce({ ok: true, status: 200 });

    await deliverSettlementWebhooks(input, { baseDelayMs: 0 });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(h.update).toHaveBeenCalledOnce();
  });

  it("gives up after maxAttempts on persistent non-2xx — never throws, no stamp", async () => {
    h.findMany.mockResolvedValue([endpoint()]);
    fetchMock.mockResolvedValue({ ok: false, status: 500 });

    await expect(deliverSettlementWebhooks(input, { maxAttempts: 2, baseDelayMs: 0 })).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(h.update).not.toHaveBeenCalled();
  });

  it("skips an endpoint whose secret can't be decrypted (no fetch, no throw)", async () => {
    h.findMany.mockResolvedValue([endpoint()]);
    h.aesDecrypt.mockImplementation(() => {
      throw new Error("bad key");
    });
    await expect(deliverSettlementWebhooks(input, { baseDelayMs: 0 })).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never throws even if the endpoint query fails", async () => {
    h.findMany.mockRejectedValue(new Error("db down"));
    await expect(deliverSettlementWebhooks(input)).resolves.toBeUndefined();
  });
});
