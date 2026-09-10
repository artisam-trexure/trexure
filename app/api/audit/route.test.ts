import { describe, it, expect, beforeEach, vi } from "vitest";
import { AppError } from "@/lib/http/problem";

const h = vi.hoisted(() => ({
  requireSession: vi.fn(),
  listAuditEntries: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ requireSession: h.requireSession }));
vi.mock("@/lib/audit/feed", () => ({ listAuditEntries: h.listAuditEntries }));

import { GET } from "@/app/api/audit/route";

const ADMIN = { id: "u_admin", username: "admin", role: "ADMIN" as const, tenantId: "t1" };
const FINANCE = { ...ADMIN, id: "u_fin", username: "fin", role: "FINANCE" as const };
const HR = { ...ADMIN, id: "u_hr", username: "hr", role: "HR" as const };
const VIEWER = { ...ADMIN, id: "u_viewer", username: "viewer", role: "VIEWER" as const };

const req = (qs = "") => new Request(`http://localhost:3000/api/audit${qs}`);

beforeEach(() => {
  vi.clearAllMocks();
  h.requireSession.mockResolvedValue(ADMIN);
  h.listAuditEntries.mockResolvedValue({ items: [], nextCursor: null });
});

describe("GET /api/audit", () => {
  it("an ADMIN can read the feed, scoped to their own tenant", async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(h.listAuditEntries).toHaveBeenCalledWith("t1", expect.objectContaining({ limit: 25 }));
  });

  it("FINANCE can read it too", async () => {
    h.requireSession.mockResolvedValue(FINANCE);
    expect((await GET(req())).status).toBe(200);
  });

  it("a VIEWER cannot read the audit log", async () => {
    h.requireSession.mockResolvedValue(VIEWER);
    expect((await GET(req())).status).toBe(403);
    expect(h.listAuditEntries).not.toHaveBeenCalled();
  });

  it("HR cannot read it either — it is not a people surface", async () => {
    h.requireSession.mockResolvedValue(HR);
    expect((await GET(req())).status).toBe(403);
    expect(h.listAuditEntries).not.toHaveBeenCalled();
  });

  it("401s an unauthenticated caller before any role check", async () => {
    h.requireSession.mockRejectedValue(new AppError(401, "Unauthorized", "Authentication required."));
    expect((await GET(req())).status).toBe(401);
  });

  it("passes actor, action and cursor filters through", async () => {
    await GET(req("?actor=u_1&action=auth.login&cursor=c_1&limit=10"));
    expect(h.listAuditEntries).toHaveBeenCalledWith("t1", {
      actor: "u_1",
      action: "auth.login",
      cursor: "c_1",
      limit: 10,
    });
  });

  it("clamps an over-large limit rather than erroring", async () => {
    await GET(req("?limit=5000"));
    expect(h.listAuditEntries).toHaveBeenCalledWith("t1", expect.objectContaining({ limit: 100 }));
  });

  it("rejects an unknown query parameter — no tenantId smuggling", async () => {
    const res = await GET(req("?tenantId=t2"));
    expect(res.status).toBe(400);
    expect(h.listAuditEntries).not.toHaveBeenCalled();
  });
});
