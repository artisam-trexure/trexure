import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  requireSession: vi.fn(),
  assertCsrf: vi.fn(),
  forTenant: vi.fn(),
  create: vi.fn(),
  findMany: vi.fn(),
  auditCreate: vi.fn(),
  aesEncrypt: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => ({ requireSession: h.requireSession }));
vi.mock("@/lib/auth/csrf", () => ({ assertCsrf: h.assertCsrf }));
vi.mock("@/lib/db", () => ({ forTenant: h.forTenant, prisma: { auditLog: { create: h.auditCreate } } }));
vi.mock("@/lib/crypto/aes", () => ({ aesEncrypt: h.aesEncrypt }));
vi.mock("@/lib/http/respond", () => ({
  problemFromError: (e: { status?: number; name?: string }) =>
    new Response(JSON.stringify({ error: true }), { status: e?.status ?? (e?.name === "ZodError" ? 422 : 500) }),
}));

import { POST, GET } from "./route";

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  h.requireSession.mockResolvedValue({ id: "u1", tenantId: "t1", role: "ADMIN" });
  h.forTenant.mockReturnValue({ webhookEndpoint: { create: h.create, findMany: h.findMany } });
  h.aesEncrypt.mockReturnValue({ ciphertext: Buffer.from("ct"), nonce: Buffer.from("no") });
  h.auditCreate.mockResolvedValue({});
});

const postReq = (body: unknown) =>
  new Request("http://x/api/webhooks/endpoints", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("POST /api/webhooks/endpoints", () => {
  it("creates an endpoint, returns the secret once, and stores it encrypted", async () => {
    h.create.mockResolvedValue({ id: "we_1", url: "https://p/hook", active: true, createdAt: new Date("2026-07-20") });

    const res = await POST(postReq({ url: "https://p/hook" }));
    expect(res.status).toBe(201);
    const body = await res.json();

    expect(body).toMatchObject({ id: "we_1", url: "https://p/hook", active: true });
    expect(typeof body.secret).toBe("string");
    expect(body.secret.startsWith("whsec_")).toBe(true);
    expect(h.assertCsrf).toHaveBeenCalledOnce();

    // The row stores ciphertext + nonce — never the plaintext secret.
    const created = (h.create.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    expect(created.secretCiphertext).toBeDefined();
    expect(created.secretNonce).toBeDefined();
    expect(created).not.toHaveProperty("secret");
    expect(h.aesEncrypt).toHaveBeenCalledOnce();
    expect(h.auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ action: "webhook.endpoint.create", target: "we_1" }) }),
    );
  });

  it("rejects a non-https url with 422 (before creating anything)", async () => {
    const res = await POST(postReq({ url: "http://insecure/hook" }));
    expect(res.status).toBe(422);
    expect(h.create).not.toHaveBeenCalled();
  });
});

describe("GET /api/webhooks/endpoints", () => {
  it("lists the tenant's endpoints without any secret material", async () => {
    h.findMany.mockResolvedValue([
      { id: "we_1", url: "https://p/hook", active: true, createdAt: new Date(), lastDeliveryAt: null },
    ]);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.endpoints).toHaveLength(1);
    expect(JSON.stringify(body).toLowerCase()).not.toContain("secret");
    // uses a select projection (no secret columns)
    const arg = h.findMany.mock.calls[0]![0] as { select: Record<string, boolean> };
    expect(arg.select).toMatchObject({ url: true, active: true });
    expect(arg.select).not.toHaveProperty("secretCiphertext");
  });
});
