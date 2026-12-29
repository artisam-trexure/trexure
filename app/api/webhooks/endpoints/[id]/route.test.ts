import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  requireSession: vi.fn(),
  assertCsrf: vi.fn(),
  forTenant: vi.fn(),
  findFirst: vi.fn(),
  del: vi.fn(),
  auditCreate: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => ({ requireSession: h.requireSession }));
vi.mock("@/lib/auth/csrf", () => ({ assertCsrf: h.assertCsrf }));
vi.mock("@/lib/db", () => ({ forTenant: h.forTenant, prisma: { auditLog: { create: h.auditCreate } } }));
vi.mock("@/lib/http/problem", () => ({
  AppError: class AppError extends Error {
    status: number;
    constructor(status: number, _title: string, _detail?: string) {
      super(_detail);
      this.status = status;
    }
  },
}));
vi.mock("@/lib/http/respond", () => ({
  problemFromError: (e: { status?: number }) => new Response(JSON.stringify({ error: true }), { status: e?.status ?? 500 }),
}));

import { DELETE } from "./route";

const params = { params: Promise.resolve({ id: "we_1" }) };
const req = () => new Request("http://x/api/webhooks/endpoints/we_1", { method: "DELETE" });

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  h.requireSession.mockResolvedValue({ id: "u1", tenantId: "t1", role: "ADMIN" });
  h.forTenant.mockReturnValue({ webhookEndpoint: { findFirst: h.findFirst, delete: h.del } });
  h.auditCreate.mockResolvedValue({});
});

describe("DELETE /api/webhooks/endpoints/[id]", () => {
  it("deletes a tenant-owned endpoint and returns 204", async () => {
    h.findFirst.mockResolvedValue({ id: "we_1" });
    h.del.mockResolvedValue({});
    const res = await DELETE(req(), params);
    expect(res.status).toBe(204);
    expect(h.assertCsrf).toHaveBeenCalledOnce();
    expect(h.del).toHaveBeenCalledWith({ where: { id: "we_1" } });
    expect(h.auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ action: "webhook.endpoint.delete", target: "we_1" }) }),
    );
  });

  it("404s when the endpoint isn't the tenant's (or doesn't exist)", async () => {
    h.findFirst.mockResolvedValue(null);
    const res = await DELETE(req(), params);
    expect(res.status).toBe(404);
    expect(h.del).not.toHaveBeenCalled();
  });
});
