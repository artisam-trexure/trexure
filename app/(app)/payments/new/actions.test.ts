import { beforeEach, describe, expect, it, vi } from "vitest";

/** The form's Idempotency-Key (#322): one form never pays twice. */
const redirect = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [] }), headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/auth/session", () => ({ requireSession: async () => ({ id: "u1" }) }));
vi.mock("@/lib/env", () => ({ env: { APP_URL: "http://localhost:3000", CSRF_SECRET: "x".repeat(32) } }));

import { createPaymentAction } from "./actions";

const KEY = "3f0c1c1e-8a53-4a7e-9a55-0d5f0b8a6a11";
const form = (over: Record<string, string> = {}) => {
  const data = new FormData();
  const fields = { recipientRef: "r", amount: "10", sourceAsset: "USDC", targetCurrency: "PHP", anchorId: "a", idempotencyKey: KEY };
  for (const [k, v] of Object.entries({ ...fields, ...over })) data.set(k, v);
  return data;
};
const submit = (over?: Record<string, string>) => createPaymentAction({ error: null }, form(over));
const fetchMock = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

describe("createPaymentAction", () => {
  it("sends the form's key and opens the payment", async () => {
    fetchMock.mockResolvedValue(Response.json({ id: "pay_1" }, { status: 201 }));
    await submit();
    expect(fetchMock.mock.calls[0]![1].headers["idempotency-key"]).toBe(KEY);
    expect(redirect).toHaveBeenCalledWith("/payments/pay_1");
  });

  it("sends nothing without a valid key", async () => {
    expect((await submit({ idempotencyKey: "" })).error).toMatch(/reload the page/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("points to the payments list when the answer never came, or the form was already submitted", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect((await submit()).error).toMatch(/could not confirm.*payments list/i);
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 409 }));
    expect((await submit()).error).toMatch(/already submitted.*payments list/i);
    expect(redirect).not.toHaveBeenCalled();
  });
});
