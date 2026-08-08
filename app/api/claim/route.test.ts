import { describe, it, expect, vi, beforeEach } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";

import { NOTE_PREFIX } from "@/lib/pool/note";

// Hoisted mock fns (vi.mock factories run before top-level consts).
const { requireReceiver, assertCsrf, submitClaim, authorizeClaimLink, enforceRateLimit, envMock } = vi.hoisted(
  () => ({
    requireReceiver: vi.fn(),
    assertCsrf: vi.fn(),
    submitClaim: vi.fn(),
    authorizeClaimLink: vi.fn(),
    enforceRateLimit: vi.fn(),
    envMock: { ENABLE_POOL_RAIL: true },
  }),
);

vi.mock("@/lib/receiver/session", () => ({ requireReceiver }));
vi.mock("@/lib/auth/csrf", () => ({ assertCsrf }));
vi.mock("@/lib/receiver/claim", () => ({ submitClaim }));
vi.mock("@/lib/receiver/claim-link", () => ({ authorizeClaimLink }));
vi.mock("@/lib/auth/rate-limit", () => ({ enforceRateLimit }));
vi.mock("@/lib/env", () => ({ env: envMock }));

import { POST } from "@/app/api/claim/route";
import { AppError } from "@/lib/http/problem";

const VALID_NOTE = NOTE_PREFIX + "a".repeat(192);
const G = Keypair.random().publicKey();
const walletBody = { note: VALID_NOTE, payout: { method: "wallet", address: G } };

function jsonReq(body: unknown): Request {
  return new Request("http://localhost/api/claim", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/claim", () => {
  beforeEach(() => {
    envMock.ENABLE_POOL_RAIL = true;
    requireReceiver.mockReset().mockResolvedValue({ id: "r1", email: "alice@example.com" });
    assertCsrf.mockReset();
    authorizeClaimLink.mockReset().mockResolvedValue({ paymentId: "pay_1", email: "alice@example.com", receiverId: null });
    enforceRateLimit.mockReset().mockResolvedValue(null);
    submitClaim.mockReset().mockResolvedValue({
      method: "wallet",
      txHash: "deadbeef",
      explorerUrl: "https://stellar.expert/explorer/testnet/tx/deadbeef",
    });
  });

  it("404s when the rail is disabled and never authenticates", async () => {
    envMock.ENABLE_POOL_RAIL = false;
    const res = await POST(jsonReq(walletBody));
    expect(res.status).toBe(404);
    expect(requireReceiver).not.toHaveBeenCalled();
    expect(submitClaim).not.toHaveBeenCalled();
  });

  it("401s without a receiver session (tenant users can't claim)", async () => {
    requireReceiver.mockRejectedValue(new AppError(401, "Unauthorized", "Receiver authentication required."));
    const res = await POST(jsonReq(walletBody));
    expect(res.status).toBe(401);
    expect(submitClaim).not.toHaveBeenCalled();
  });

  it("403s when CSRF fails", async () => {
    assertCsrf.mockImplementation(() => {
      throw new AppError(403, "CSRF check failed");
    });
    const res = await POST(jsonReq(walletBody));
    expect(res.status).toBe(403);
    expect(submitClaim).not.toHaveBeenCalled();
  });

  it("422s on an invalid claim (bad note)", async () => {
    const res = await POST(jsonReq({ note: "nope", payout: { method: "wallet", address: G } }));
    expect(res.status).toBe(422);
    expect(submitClaim).not.toHaveBeenCalled();
  });

  it("dispatches a valid wallet claim to the receiver id (200)", async () => {
    const res = await POST(jsonReq(walletBody));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.txHash).toBe("deadbeef");
    expect(submitClaim).toHaveBeenCalledWith(
      { receiverId: "r1" },
      { note: VALID_NOTE, payout: { method: "wallet", address: G } },
    );
  });

  it("passes through the P4/P5 not-implemented boundary (501)", async () => {
    submitClaim.mockRejectedValue(new AppError(501, "Not implemented yet", "Wallet claims are wired in P4 (#86)."));
    const res = await POST(jsonReq(walletBody));
    expect(res.status).toBe(501);
  });

  // #184 — claim-link token path: no account, no session, no CSRF cookie.
  describe("claim-link token auth", () => {
    const tokenBody = { ...walletBody, claimToken: "tok_abc" };

    it("claims with the link token alone — no session, no CSRF check", async () => {
      const res = await POST(jsonReq(tokenBody));
      expect(res.status).toBe(200);
      expect(requireReceiver).not.toHaveBeenCalled();
      expect(assertCsrf).not.toHaveBeenCalled();
      // The grant's paymentId is passed through so the claim stays bound to it.
      expect(submitClaim).toHaveBeenCalledWith(
        { receiverId: null, paymentId: "pay_1" },
        { note: VALID_NOTE, payout: { method: "wallet", address: G } },
      );
    });

    it("attributes the payment when the link's email already has a receiver account", async () => {
      authorizeClaimLink.mockResolvedValue({ paymentId: "pay_1", email: "alice@example.com", receiverId: "r9" });
      await POST(jsonReq(tokenBody));
      expect(submitClaim).toHaveBeenCalledWith(
        { receiverId: "r9", paymentId: "pay_1" },
        expect.anything(),
      );
    });

    it("401s on an unknown or expired token, without falling back to the session", async () => {
      authorizeClaimLink.mockResolvedValue(null);
      const res = await POST(jsonReq(tokenBody));
      expect(res.status).toBe(401);
      expect(requireReceiver).not.toHaveBeenCalled();
      expect(submitClaim).not.toHaveBeenCalled();
    });

    it("429s a token being ground, before any authorization work", async () => {
      enforceRateLimit.mockResolvedValue(new Response(null, { status: 429 }));
      const res = await POST(jsonReq(tokenBody));
      expect(res.status).toBe(429);
      expect(authorizeClaimLink).not.toHaveBeenCalled();
      expect(submitClaim).not.toHaveBeenCalled();
    });

    it("still 422s an invalid claim on the token path", async () => {
      const res = await POST(jsonReq({ note: "nope", payout: { method: "wallet", address: G }, claimToken: "tok_abc" }));
      expect(res.status).toBe(422);
      expect(submitClaim).not.toHaveBeenCalled();
    });
  });
});
