import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  requireSession: vi.fn(),
  assertCsrf: vi.fn(),
  recordAudit: vi.fn().mockResolvedValue(undefined),
  findFirst: vi.fn(),
  count: vi.fn(),
  update: vi.fn(),
  deleteSessions: vi.fn().mockResolvedValue({ count: 1 }),
}));

vi.mock("@/lib/auth/session", () => ({ requireSession: h.requireSession }));
vi.mock("@/lib/auth/csrf", () => ({ assertCsrf: h.assertCsrf }));
vi.mock("@/lib/audit/log", () => ({ recordAudit: h.recordAudit }));
vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findFirst: h.findFirst, count: h.count, update: h.update },
    session: { deleteMany: h.deleteSessions },
  },
}));

import { PATCH } from "@/app/api/team/members/[id]/route";

const ADMIN = { id: "u_admin", username: "admin", role: "ADMIN" as const, tenantId: "t1" };
const VIEWER = { ...ADMIN, id: "u_viewer", username: "viewer", role: "VIEWER" as const };

const ctx = (id = "u_member") => ({ params: Promise.resolve({ id }) });
const req = (body: unknown) =>
  new Request("http://localhost:3000/api/team/members/u_member", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.assertCsrf.mockReset();
  h.requireSession.mockResolvedValue(ADMIN);
  h.findFirst.mockResolvedValue({ id: "u_member", role: "VIEWER", deactivatedAt: null });
  h.count.mockResolvedValue(1);
  h.update.mockResolvedValue({ id: "u_member", username: "member", role: "FINANCE", deactivatedAt: null });
});

describe("PATCH /api/team/members/[id]", () => {
  it("an ADMIN can change a member's role", async () => {
    const res = await PATCH(req({ role: "FINANCE" }), ctx());
    expect(res.status).toBe(200);
    expect(h.update).toHaveBeenCalledWith(expect.objectContaining({ data: { role: "FINANCE" } }));
    expect(h.recordAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "team.member.role" }));
  });

  it("deactivating also kills that member's live sessions", async () => {
    h.update.mockResolvedValue({ id: "u_member", username: "member", role: "VIEWER", deactivatedAt: new Date() });
    const res = await PATCH(req({ deactivate: true }), ctx());
    expect(res.status).toBe(200);
    expect(h.deleteSessions).toHaveBeenCalledWith({ where: { userId: "u_member" } });
    expect(h.recordAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "team.member.deactivate" }));
  });

  it("reactivating clears deactivatedAt and does not touch sessions", async () => {
    h.findFirst.mockResolvedValue({ id: "u_member", role: "VIEWER", deactivatedAt: new Date() });
    h.update.mockResolvedValue({ id: "u_member", username: "member", role: "VIEWER", deactivatedAt: null });

    const res = await PATCH(req({ deactivate: false }), ctx());
    expect(res.status).toBe(200);
    expect(h.update).toHaveBeenCalledWith(expect.objectContaining({ data: { deactivatedAt: null } }));
    expect(h.deleteSessions).not.toHaveBeenCalled();
    expect(h.recordAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "team.member.reactivate" }));
  });

  it("reactivating a deactivated admin is never blocked by the last-admin guard", async () => {
    h.findFirst.mockResolvedValue({ id: "u_member", role: "ADMIN", deactivatedAt: new Date() });
    h.count.mockResolvedValue(0); // caller is the only ACTIVE admin
    h.update.mockResolvedValue({ id: "u_member", username: "member", role: "ADMIN", deactivatedAt: null });

    expect((await PATCH(req({ deactivate: false }), ctx())).status).toBe(200);
  });

  it("a VIEWER cannot manage members", async () => {
    h.requireSession.mockResolvedValue(VIEWER);
    expect((await PATCH(req({ role: "ADMIN" }), ctx())).status).toBe(403);
    expect(h.update).not.toHaveBeenCalled();
  });

  it("refuses to modify yourself", async () => {
    const res = await PATCH(req({ role: "VIEWER" }), ctx("u_admin"));
    expect(res.status).toBe(409);
    expect(h.update).not.toHaveBeenCalled();
  });

  it("404s a member from another workspace without confirming it exists", async () => {
    h.findFirst.mockResolvedValue(null);
    const res = await PATCH(req({ role: "VIEWER" }), ctx("u_other_tenant"));
    expect(res.status).toBe(404);
    expect(h.update).not.toHaveBeenCalled();
    // The lookup is always tenant-scoped.
    expect(h.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "u_other_tenant", tenantId: "t1" } }),
    );
  });

  it("keeps at least one active admin", async () => {
    h.findFirst.mockResolvedValue({ id: "u_member", role: "ADMIN", deactivatedAt: null });
    h.count.mockResolvedValue(0); // no OTHER active admin
    expect((await PATCH(req({ role: "VIEWER" }), ctx())).status).toBe(409);
    expect((await PATCH(req({ deactivate: true }), ctx())).status).toBe(409);
    expect(h.update).not.toHaveBeenCalled();
  });

  it("allows demoting an admin while another admin remains", async () => {
    h.findFirst.mockResolvedValue({ id: "u_member", role: "ADMIN", deactivatedAt: null });
    h.count.mockResolvedValue(1);
    expect((await PATCH(req({ role: "VIEWER" }), ctx())).status).toBe(200);
  });

  it("rejects an empty patch", async () => {
    expect((await PATCH(req({}), ctx())).status).toBe(400);
    expect(h.update).not.toHaveBeenCalled();
  });
});
