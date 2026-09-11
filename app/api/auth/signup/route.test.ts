import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  completeSignup: vi.fn(),
  rateLimit: vi.fn(),
}));

vi.mock("@/lib/auth/signup", () => ({
  completeSignup: h.completeSignup,
  SIGNUP_RATE_LIMIT: { limit: 5, windowSec: 3600 },
  signupRateLimitKey: (ip: string) => `signup:ip:${ip}`,
}));
vi.mock("@/lib/auth/rate-limit", () => ({ rateLimit: h.rateLimit }));
vi.mock("@/lib/log", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { POST } from "@/app/api/auth/signup/route";

const body = { tenantName: "Acme Co", username: "founder", password: "correct-horse-battery" };

const req = (b: unknown = body, extraHeaders: Record<string, string> = {}) =>
  new Request("http://localhost:3000/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "9.9.9.9", ...extraHeaders },
    body: JSON.stringify(b),
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.rateLimit.mockResolvedValue({ allowed: true, retryAfterSec: 0 });
  h.completeSignup.mockResolvedValue({ tenantId: "t_new", userId: "u_new", samplePaymentId: "p1" });
});

describe("POST /api/auth/signup", () => {
  it("provisions the workspace on a same-origin request", async () => {
    const res = await POST(req(body, { origin: "http://localhost:3000", "sec-fetch-site": "same-origin" }));
    expect(res.status).toBe(201);
    expect(h.completeSignup).toHaveBeenCalledTimes(1);
  });

  it("refuses a cross-site POST before provisioning anything (login-CSRF, #237)", async () => {
    const res = await POST(req(body, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }));
    expect(res.status).toBe(403);
    expect(h.completeSignup).not.toHaveBeenCalled();
  });

  it("refuses a foreign Origin even without Sec-Fetch-Site (login-CSRF, #237)", async () => {
    const res = await POST(req(body, { origin: "https://evil.example" }));
    expect(res.status).toBe(403);
    expect(h.completeSignup).not.toHaveBeenCalled();
  });
});
