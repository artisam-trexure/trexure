import { describe, it, expect, beforeEach, vi } from "vitest";
import { AppError } from "@/lib/http/problem";

const h = vi.hoisted(() => ({
  createSession: vi.fn().mockResolvedValue(undefined),
  rateLimit: vi.fn(),
  recordAudit: vi.fn().mockResolvedValue(undefined),
  acceptInvitation: vi.fn(),
  assertCsrf: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ createSession: h.createSession }));
vi.mock("@/lib/auth/rate-limit", () => ({ rateLimit: h.rateLimit }));
vi.mock("@/lib/audit/log", () => ({ recordAudit: h.recordAudit }));
vi.mock("@/lib/auth/csrf", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/csrf")>()),
  assertCsrf: h.assertCsrf,
}));
vi.mock("@/lib/team/invitation", () => ({
  acceptInvitation: h.acceptInvitation,
  ACCEPT_RATE_LIMIT: { limit: 10, windowSec: 600 },
  acceptRateLimitKey: (ip: string) => `team:invite:accept:${ip}`,
}));

import { POST } from "@/app/api/team/invitations/accept/route";

const body = {
  token: "a".repeat(43),
  username: "newcomer",
  password: "correct-horse-battery",
};

const req = (b: unknown = body, extraHeaders: Record<string, string> = {}) =>
  new Request("http://localhost:3000/api/team/invitations/accept", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "9.9.9.9", ...extraHeaders },
    body: JSON.stringify(b),
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.rateLimit.mockResolvedValue({ allowed: true, retryAfterSec: 0 });
  h.acceptInvitation.mockResolvedValue({ userId: "u_new", tenantId: "t1", role: "FINANCE" });
});

describe("POST /api/team/invitations/accept", () => {
  it("redeems the token, opens a session, and audits the join", async () => {
    const res = await POST(req());
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ ok: true, tenantId: "t1", role: "FINANCE" });
    expect(h.createSession).toHaveBeenCalledWith("u_new", "9.9.9.9", undefined);
    expect(h.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "team.invitation.accept", tenantId: "t1", userId: "u_new" }),
    );
  });

  it("is exempt from the double-submit token — the credential is in the body, not a cookie", async () => {
    await POST(req());
    expect(h.assertCsrf).not.toHaveBeenCalled();
  });

  it("refuses a cross-site POST before spending the token or minting a session (login-CSRF, #237)", async () => {
    const res = await POST(req(body, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }));
    expect(res.status).toBe(403);
    expect(h.acceptInvitation).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it("refuses a foreign Origin even without Sec-Fetch-Site (login-CSRF, #237)", async () => {
    const res = await POST(req(body, { origin: "https://evil.example" }));
    expect(res.status).toBe(403);
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it("accepts the same-origin fetch the invite page makes", async () => {
    const res = await POST(req(body, { origin: "http://localhost:3000", "sec-fetch-site": "same-origin" }));
    expect(res.status).toBe(201);
    expect(h.createSession).toHaveBeenCalledTimes(1);
  });

  it("422s a payload that is missing the token", async () => {
    const res = await POST(req({ username: "newcomer", password: "correct-horse-battery" }));
    expect(res.status).toBe(422);
    expect(h.acceptInvitation).not.toHaveBeenCalled();
  });

  it("enforces the weak-password policy before touching the invite", async () => {
    const res = await POST(req({ ...body, password: "short" }));
    expect(res.status).toBe(422);
    expect(h.acceptInvitation).not.toHaveBeenCalled();
  });

  it("throttles per IP", async () => {
    h.rateLimit.mockResolvedValue({ allowed: false, retryAfterSec: 42 });
    const res = await POST(req());
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("42");
    expect(h.acceptInvitation).not.toHaveBeenCalled();
  });

  it("401s a spent or unknown token, and opens no session", async () => {
    h.acceptInvitation.mockRejectedValue(
      new AppError(401, "Invalid invitation", "This invitation link is invalid, expired, or already used."),
    );
    const res = await POST(req());
    expect(res.status).toBe(401);
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it("does not echo the token back in an error", async () => {
    h.acceptInvitation.mockRejectedValue(new AppError(401, "Invalid invitation", "Nope."));
    const res = await POST(req());
    expect(await res.text()).not.toContain(body.token);
  });
});
