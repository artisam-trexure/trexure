import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  requirePlatformAdmin: vi.fn(),
  assertCsrf: vi.fn(),
  lookupTx: vi.fn(),
  settleLockedPayout: vi.fn().mockResolvedValue(undefined),
  releaseLockedPayout: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/auth/session", () => ({ requirePlatformAdmin: h.requirePlatformAdmin }));
vi.mock("@/lib/auth/csrf", () => ({ assertCsrf: h.assertCsrf }));
vi.mock("@/lib/spp/reconcile", () => ({ lookupTx: h.lookupTx, settleLockedPayout: h.settleLockedPayout, releaseLockedPayout: h.releaseLockedPayout }));

import { POST } from "@/app/api/admin/spp-payouts/[id]/route";
import { AppError } from "@/lib/http/problem";

const TX = "a".repeat(64);
const call = (id: string, body: unknown) =>
  POST(new Request(`http://localhost:3000/api/admin/spp-payouts/${id}`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "9.9.9.9" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  h.requirePlatformAdmin.mockResolvedValue({ id: "u_admin" });
});

describe("POST /api/admin/spp-payouts/[id] (#279)", () => {
  it("requires a platform admin (401/403 from the guard) and CSRF", async () => {
    h.requirePlatformAdmin.mockRejectedValueOnce(new AppError(403, "Forbidden", "nope"));
    expect((await call("p1", { action: "settle", txHash: TX })).status).toBe(403);
    h.assertCsrf.mockImplementationOnce(() => { throw new AppError(403, "Forbidden", "csrf"); });
    expect((await call("p1", { action: "settle", txHash: TX })).status).toBe(403);
    expect(h.settleLockedPayout).not.toHaveBeenCalled();
  });

  it("settle verifies the tx on-chain first and refuses a non-SUCCESS tx", async () => {
    h.lookupTx.mockResolvedValue({ status: "FAILED" });
    expect((await call("p1", { action: "settle", txHash: TX })).status).toBe(409);
    expect(h.settleLockedPayout).not.toHaveBeenCalled();
    h.lookupTx.mockResolvedValue({ status: "SUCCESS", ledger: 42 });
    const res = await call("p1", { action: "settle", txHash: TX });
    expect(res.status).toBe(200);
    expect(h.settleLockedPayout).toHaveBeenCalledWith("p1", { txHash: TX, ledger: 42 }, { source: "admin", userId: "u_admin", ip: "9.9.9.9" });
  });

  it("release requires the payment id to be retyped and a reason", async () => {
    expect((await call("p1", { action: "release", confirm: "p2", reason: "wrong id" })).status).toBe(422);
    expect((await call("p1", { action: "release", confirm: "p1", reason: "" })).status).toBe(422);
    expect(h.releaseLockedPayout).not.toHaveBeenCalled();
    expect((await call("p1", { action: "release", confirm: "p1", reason: "operator confirmed tx never landed" })).status).toBe(200);
    expect(h.releaseLockedPayout).toHaveBeenCalledWith("p1", { source: "admin", userId: "u_admin", reason: "operator confirmed tx never landed", ip: "9.9.9.9" });
  });

  it("rejects a malformed body with 422 and surfaces library AppErrors", async () => {
    expect((await call("p1", { action: "settle", txHash: "xyz" })).status).toBe(422);
    h.lookupTx.mockResolvedValue({ status: "SUCCESS", ledger: 1 });
    h.settleLockedPayout.mockRejectedValueOnce(new AppError(404, "Not found", "no such"));
    expect((await call("p1", { action: "settle", txHash: TX })).status).toBe(404);
  });
});
