import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  createEmployeeSession: vi.fn().mockResolvedValue(undefined),
  rateLimit: vi.fn(),
  recordAudit: vi.fn().mockResolvedValue(undefined),
  verifyEmployeeCredentials: vi.fn(),
}));

vi.mock("@/lib/employee/session", () => ({ createEmployeeSession: h.createEmployeeSession }));
vi.mock("@/lib/auth/rate-limit", () => ({ rateLimit: h.rateLimit }));
vi.mock("@/lib/audit/log", () => ({ recordAudit: h.recordAudit }));
vi.mock("@/lib/employee/auth", () => ({ verifyEmployeeCredentials: h.verifyEmployeeCredentials }));
vi.mock("@/lib/log", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { POST } from "@/app/api/employee/login/route";

const body = { email: "alice@example.test", password: "correct-horse-battery" };

const req = (b: unknown = body, extraHeaders: Record<string, string> = {}) =>
  new Request("http://localhost:3000/api/employee/login", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "9.9.9.9", ...extraHeaders },
    body: JSON.stringify(b),
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.rateLimit.mockResolvedValue({ allowed: true, retryAfterSec: 0 });
  h.verifyEmployeeCredentials.mockResolvedValue({ employeeUserId: "eu1", employeeId: "e1", tenantId: "t1" });
});

describe("POST /api/employee/login", () => {
  it("signs a matching employee in and audits it", async () => {
    const res = await POST(req(body, { origin: "http://localhost:3000", "sec-fetch-site": "same-origin" }));
    expect(res.status).toBe(200);
    expect(h.createEmployeeSession).toHaveBeenCalledWith("eu1", "t1", "9.9.9.9", undefined);
    expect(h.recordAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "employee.login", tenantId: "t1" }));
  });

  it("401s a bad credential without minting a session", async () => {
    h.verifyEmployeeCredentials.mockResolvedValue(null);
    const res = await POST(req());
    expect(res.status).toBe(401);
    expect(h.createEmployeeSession).not.toHaveBeenCalled();
  });

  it("refuses a cross-site POST before verifying anything (login-CSRF, #237)", async () => {
    const res = await POST(req(body, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }));
    expect(res.status).toBe(403);
    expect(h.verifyEmployeeCredentials).not.toHaveBeenCalled();
    expect(h.createEmployeeSession).not.toHaveBeenCalled();
  });

  it("refuses a foreign Origin even without Sec-Fetch-Site (login-CSRF, #237)", async () => {
    const res = await POST(req(body, { origin: "https://evil.example" }));
    expect(res.status).toBe(403);
    expect(h.createEmployeeSession).not.toHaveBeenCalled();
  });
});
