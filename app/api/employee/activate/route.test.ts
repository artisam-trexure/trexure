import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  createEmployeeSession: vi.fn().mockResolvedValue(undefined),
  rateLimit: vi.fn(),
  recordAudit: vi.fn().mockResolvedValue(undefined),
  activateEmployee: vi.fn(),
}));

vi.mock("@/lib/employee/session", () => ({ createEmployeeSession: h.createEmployeeSession }));
vi.mock("@/lib/auth/rate-limit", () => ({ rateLimit: h.rateLimit }));
vi.mock("@/lib/audit/log", () => ({ recordAudit: h.recordAudit }));
vi.mock("@/lib/employee/activation", () => ({ activateEmployee: h.activateEmployee }));

import { POST } from "@/app/api/employee/activate/route";

const body = { token: "a".repeat(43), password: "correct-horse-battery" };

const req = (b: unknown = body, extraHeaders: Record<string, string> = {}) =>
  new Request("http://localhost:3000/api/employee/activate", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "9.9.9.9", ...extraHeaders },
    body: JSON.stringify(b),
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.rateLimit.mockResolvedValue({ allowed: true, retryAfterSec: 0 });
  h.activateEmployee.mockResolvedValue({ employeeUserId: "eu1", tenantId: "t1" });
});

describe("POST /api/employee/activate", () => {
  it("sets the password behind the token and signs the employee in", async () => {
    const res = await POST(req(body, { origin: "http://localhost:3000", "sec-fetch-site": "same-origin" }));
    expect(res.status).toBe(200);
    expect(h.activateEmployee).toHaveBeenCalledWith(body.token, body.password);
    expect(h.createEmployeeSession).toHaveBeenCalledWith("eu1", "t1", "9.9.9.9", undefined);
  });

  it("refuses a cross-site POST before spending the activation token (login-CSRF, #237)", async () => {
    const res = await POST(req(body, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }));
    expect(res.status).toBe(403);
    expect(h.activateEmployee).not.toHaveBeenCalled();
    expect(h.createEmployeeSession).not.toHaveBeenCalled();
  });

  it("refuses a foreign Origin even without Sec-Fetch-Site (login-CSRF, #237)", async () => {
    const res = await POST(req(body, { origin: "https://evil.example" }));
    expect(res.status).toBe(403);
    expect(h.activateEmployee).not.toHaveBeenCalled();
  });
});
