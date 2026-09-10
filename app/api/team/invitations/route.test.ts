import { describe, it, expect, beforeEach, vi } from "vitest";
import { AppError } from "@/lib/http/problem";

const h = vi.hoisted(() => ({
  requireSession: vi.fn(),
  assertCsrf: vi.fn(),
  enforceRateLimit: vi.fn(),
  createInvitation: vi.fn(),
  recordAudit: vi.fn().mockResolvedValue(undefined),
  findTenant: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ requireSession: h.requireSession }));
vi.mock("@/lib/auth/csrf", () => ({ assertCsrf: h.assertCsrf }));
vi.mock("@/lib/auth/rate-limit", () => ({ enforceRateLimit: h.enforceRateLimit }));
vi.mock("@/lib/audit/log", () => ({ recordAudit: h.recordAudit }));
vi.mock("@/lib/db", () => ({ prisma: { tenant: { findUnique: h.findTenant } } }));
vi.mock("@/lib/team/invitation", () => ({
  createInvitation: h.createInvitation,
  INVITE_RATE_LIMIT: { limit: 20, windowSec: 3600 },
  inviteRateLimitKey: (t: string) => `team:invite:${t}`,
}));

import { POST } from "@/app/api/team/invitations/route";

const ADMIN = { id: "u_admin", username: "admin", role: "ADMIN" as const, tenantId: "t1" };
const VIEWER = { ...ADMIN, id: "u_viewer", username: "viewer", role: "VIEWER" as const };
const FINANCE = { ...ADMIN, id: "u_fin", username: "fin", role: "FINANCE" as const };

const req = (body: unknown) =>
  new Request("http://localhost:3000/api/team/invitations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.assertCsrf.mockReset(); // clearAllMocks keeps implementations; the CSRF case sets a thrower
  h.requireSession.mockResolvedValue(ADMIN);
  h.enforceRateLimit.mockResolvedValue(null);
  h.findTenant.mockResolvedValue({ name: "Acme" });
  h.createInvitation.mockResolvedValue({
    invite: {
      id: "inv_1",
      email: "colleague@acme.test",
      role: "FINANCE",
      expiresAt: new Date("2026-10-01T00:00:00.000Z"),
      createdAt: new Date("2026-09-24T00:00:00.000Z"),
      invitedByUserId: "u_admin",
    },
    delivered: true,
  });
});

describe("POST /api/team/invitations", () => {
  it("an ADMIN can invite a colleague", async () => {
    const res = await POST(req({ email: "colleague@acme.test", role: "FINANCE" }));
    expect(res.status).toBe(201);
    expect(h.createInvitation).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "t1", email: "colleague@acme.test", role: "FINANCE", invitedByUserId: "u_admin" }),
    );
    expect(h.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "team.invitation.create", tenantId: "t1", target: "inv_1" }),
    );
  });

  it("never returns the invite token in the response", async () => {
    const res = await POST(req({ email: "colleague@acme.test", role: "FINANCE" }));
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(["id", "email", "role", "expiresAt", "createdAt", "delivered"]);
    expect(JSON.stringify(body)).not.toMatch(/token/i);
  });

  it("a VIEWER cannot invite (403) and nothing is created", async () => {
    h.requireSession.mockResolvedValue(VIEWER);
    const res = await POST(req({ email: "colleague@acme.test", role: "VIEWER" }));
    expect(res.status).toBe(403);
    expect(h.createInvitation).not.toHaveBeenCalled();
    expect(h.recordAudit).not.toHaveBeenCalled();
  });

  it("team management is ADMIN-only — FINANCE cannot invite either", async () => {
    h.requireSession.mockResolvedValue(FINANCE);
    expect((await POST(req({ email: "x@acme.test", role: "VIEWER" }))).status).toBe(403);
    expect(h.createInvitation).not.toHaveBeenCalled();
  });

  it("401s an unauthenticated caller before any role check", async () => {
    h.requireSession.mockRejectedValue(new AppError(401, "Unauthorized", "Authentication required."));
    expect((await POST(req({ email: "x@acme.test", role: "VIEWER" }))).status).toBe(401);
  });

  it("does not create when CSRF fails", async () => {
    h.assertCsrf.mockImplementation(() => {
      throw new AppError(403, "Forbidden", "Invalid CSRF token.");
    });
    const res = await POST(req({ email: "colleague@acme.test", role: "FINANCE" }));
    expect(res.status).toBe(403);
    expect(h.createInvitation).not.toHaveBeenCalled();
  });

  it("honours the per-tenant rate limit", async () => {
    h.enforceRateLimit.mockResolvedValue(new Response(null, { status: 429 }));
    expect((await POST(req({ email: "colleague@acme.test", role: "FINANCE" }))).status).toBe(429);
    expect(h.createInvitation).not.toHaveBeenCalled();
  });

  it("rejects an unknown role — an invite can never grant platform admin", async () => {
    const res = await POST(req({ email: "colleague@acme.test", role: "PLATFORM_ADMIN" }));
    expect(res.status).toBe(400);
    expect(h.createInvitation).not.toHaveBeenCalled();
  });
});
