import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  getSessionUser: vi.fn(),
  assertCsrf: vi.fn(),
  resolveApiKey: vi.fn(),
  enforceRateLimit: vi.fn(),
  createPayment: vi.fn(),
  listPayments: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ getSessionUser: h.getSessionUser }));
vi.mock("@/lib/auth/csrf", () => ({ assertCsrf: h.assertCsrf }));
vi.mock("@/lib/auth/api-key", () => ({ resolveApiKey: h.resolveApiKey }));
vi.mock("@/lib/auth/rate-limit", () => ({ enforceRateLimit: h.enforceRateLimit }));
vi.mock("@/lib/payments/service", () => ({ createPayment: h.createPayment, listPayments: h.listPayments }));
vi.mock("@/lib/idempotency", () => ({
  reserveIdempotent: vi.fn(),
  setCachedIdempotent: vi.fn(),
  releaseIdempotent: vi.fn(),
  IDEM_PENDING: "__pending__",
  DEFAULT_TTL_SEC: 86_400,
}));
vi.mock("@/lib/env", () => ({ env: { ENABLE_NEW_PAYMENTS: true } }));
vi.mock("@/lib/http/problem", () => ({
  problem: (status: number, title: string, detail?: string) =>
    new Response(JSON.stringify({ status, title, detail }), {
      status,
      headers: { "content-type": "application/problem+json" },
    }),
  AppError: class AppError extends Error {},
}));

import { POST, GET } from "./route";

const body = {
  recipientRef: "Acme Inc",
  amount: "1500.00",
  sourceAsset: "USDC",
  targetCurrency: "PHP",
  anchorId: "anchor_1",
};

const postReq = (headers?: Record<string, string>) =>
  new Request("http://x/api/payments", {
    method: "POST",
    headers: { "content-type": "application/json", ...(headers ?? {}) },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  Object.values(h).forEach((fn) => fn.mockReset());
  h.enforceRateLimit.mockResolvedValue(null); // allowed by default
  h.createPayment.mockResolvedValue({ id: "pay_1", status: "PENDING" });
  h.listPayments.mockResolvedValue({ items: [], nextCursor: null });
});

describe("POST /api/payments — dual auth", () => {
  it("creates for a session user (CSRF-gated), scoped to their tenant", async () => {
    h.getSessionUser.mockResolvedValue({ id: "u1", tenantId: "t1", role: "FINANCE", username: "a" });
    const res = await POST(postReq());
    expect(res.status).toBe(201);
    expect(h.assertCsrf).toHaveBeenCalledOnce();
    expect(h.createPayment).toHaveBeenCalledWith("t1", expect.objectContaining({ recipientRef: "Acme Inc" }));
    expect(h.resolveApiKey).not.toHaveBeenCalled();
  });

  it("creates for a Bearer API key — CSRF-exempt, rate-limited, tenant-scoped", async () => {
    h.getSessionUser.mockResolvedValue(null);
    h.resolveApiKey.mockResolvedValue({ tenantId: "t2" });
    const res = await POST(postReq({ authorization: "Bearer sk_live_x" }));
    expect(res.status).toBe(201);
    expect(h.assertCsrf).not.toHaveBeenCalled(); // bearer bypasses CSRF
    expect(h.enforceRateLimit).toHaveBeenCalledWith("api:payments:create:t2", expect.any(Object));
    expect(h.createPayment).toHaveBeenCalledWith("t2", expect.any(Object));
  });

  it("429s an over-limit API-key create, before creating anything", async () => {
    h.getSessionUser.mockResolvedValue(null);
    h.resolveApiKey.mockResolvedValue({ tenantId: "t2" });
    h.enforceRateLimit.mockResolvedValue(new Response(JSON.stringify({ status: 429 }), { status: 429 }));
    const res = await POST(postReq({ authorization: "Bearer sk_live_x" }));
    expect(res.status).toBe(429);
    expect(h.createPayment).not.toHaveBeenCalled();
  });

  it("401s when neither a session nor a valid key is present", async () => {
    h.getSessionUser.mockResolvedValue(null);
    h.resolveApiKey.mockResolvedValue(null);
    const res = await POST(postReq({ authorization: "Bearer bad" }));
    expect(res.status).toBe(401);
    expect(h.createPayment).not.toHaveBeenCalled();
  });
});

describe("GET /api/payments — dual auth", () => {
  it("lists for a session user", async () => {
    h.getSessionUser.mockResolvedValue({ id: "u1", tenantId: "t1", role: "VIEWER", username: "a" });
    const res = await GET(new Request("http://x/api/payments"));
    expect(res.status).toBe(200);
    expect(h.listPayments).toHaveBeenCalledWith("t1", expect.any(Object));
  });

  it("lists for a Bearer API key (rate-limited)", async () => {
    h.getSessionUser.mockResolvedValue(null);
    h.resolveApiKey.mockResolvedValue({ tenantId: "t2" });
    const res = await GET(new Request("http://x/api/payments", { headers: { authorization: "Bearer sk_live_x" } }));
    expect(res.status).toBe(200);
    expect(h.enforceRateLimit).toHaveBeenCalledWith("api:payments:list:t2", expect.any(Object));
    expect(h.listPayments).toHaveBeenCalledWith("t2", expect.any(Object));
  });

  it("401s with neither session nor key", async () => {
    h.getSessionUser.mockResolvedValue(null);
    const res = await GET(new Request("http://x/api/payments"));
    expect(res.status).toBe(401);
    expect(h.listPayments).not.toHaveBeenCalled();
  });
});
