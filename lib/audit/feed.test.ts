import { describe, it, expect, beforeAll, afterAll } from "vitest";

import { prisma } from "@/lib/db";
import { listAuditEntries, listAuditFilterOptions } from "@/lib/audit/feed";

/**
 * The activity feed against real Postgres. The properties that matter: a tenant
 * sees its own history and only its own, and the projection cannot carry the
 * `metadata` bag onto a screen.
 */

let tenantA: string;
let tenantB: string;
let aliceId: string;
let bobId: string;
let carolId: string; // Tenant B

const stamp = Date.now();

beforeAll(async () => {
  const [a, b] = await Promise.all([
    prisma.tenant.create({ data: { name: `feed-A-${stamp}` } }),
    prisma.tenant.create({ data: { name: `feed-B-${stamp}` } }),
  ]);
  tenantA = a.id;
  tenantB = b.id;

  const [alice, bob, carol] = await Promise.all([
    prisma.user.create({ data: { tenantId: tenantA, username: `alice-${stamp}`, passwordHash: "x", role: "ADMIN" } }),
    prisma.user.create({ data: { tenantId: tenantA, username: `bob-${stamp}`, passwordHash: "x", role: "FINANCE" } }),
    prisma.user.create({ data: { tenantId: tenantB, username: `carol-${stamp}`, passwordHash: "x", role: "ADMIN" } }),
  ]);
  aliceId = alice.id;
  bobId = bob.id;
  carolId = carol.id;

  // Oldest first so `createdAt` ordering is unambiguous.
  const base = new Date("2026-03-01T00:00:00.000Z").getTime();
  const at = (minutes: number) => new Date(base + minutes * 60_000);

  await prisma.auditLog.createMany({
    data: [
      { tenantId: tenantA, userId: aliceId, action: "auth.login", createdAt: at(0) },
      // A metadata bag with something that must never reach a screen.
      {
        tenantId: tenantA,
        userId: aliceId,
        action: "viewkey.update",
        target: tenantA,
        ip: "203.0.113.9",
        metadata: { secretish: "SHOULD-NEVER-RENDER-abc123" },
        createdAt: at(1),
      },
      { tenantId: tenantA, userId: bobId, action: "apikey.create", target: "key_1", createdAt: at(2) },
      { tenantId: tenantA, userId: null, action: "webhook.received", target: "evt_1", createdAt: at(3) },
      // Same tenant, but attributed to a user who belongs to ANOTHER tenant —
      // the shape a platform operator acting cross-tenant leaves behind.
      { tenantId: tenantA, userId: carolId, action: "admin.tenants.list", createdAt: at(4) },
      { tenantId: tenantB, userId: carolId, action: "auth.login", createdAt: at(5) },
      { tenantId: tenantB, userId: carolId, action: "apikey.create", target: "key_b", createdAt: at(6) },
    ],
  });
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
  await prisma.user.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  await prisma.$disconnect();
});

describe("audit activity feed (#226)", () => {
  it("returns this tenant's entries, newest first", async () => {
    const page = await listAuditEntries(tenantA, { limit: 25 });
    expect(page.items).toHaveLength(5);
    expect(page.items[0]!.action).toBe("admin.tenants.list");
    expect(page.items.at(-1)!.action).toBe("auth.login");
  });

  it("never returns another tenant's entries", async () => {
    const a = await listAuditEntries(tenantA, { limit: 100 });
    const b = await listAuditEntries(tenantB, { limit: 100 });

    expect(b.items).toHaveLength(2);
    expect(b.items.every((e) => e.target !== "key_1")).toBe(true);
    expect(a.items.every((e) => e.target !== "key_b")).toBe(true);
  });

  it("never projects metadata or ip — not even as an extra key", async () => {
    const page = await listAuditEntries(tenantA, { limit: 25 });
    for (const entry of page.items) {
      expect(Object.keys(entry).sort()).toEqual(["action", "actor", "actorId", "createdAt", "id", "target"]);
    }
    expect(JSON.stringify(page)).not.toContain("SHOULD-NEVER-RENDER");
    expect(JSON.stringify(page)).not.toContain("203.0.113.9");
  });

  it("resolves the actor's username, and leaves system actions unattributed", async () => {
    const page = await listAuditEntries(tenantA, { limit: 25 });
    const login = page.items.find((e) => e.action === "auth.login")!;
    expect(login.actor).toBe(`alice-${stamp}`);

    const webhook = page.items.find((e) => e.action === "webhook.received")!;
    expect(webhook.actor).toBeNull();
  });

  it("does not leak a foreign tenant's username through an actor id", async () => {
    // The row is Tenant A's, but names a Tenant B user. The name lookup is
    // tenant-scoped, so it resolves to null rather than to carol's username.
    const page = await listAuditEntries(tenantA, { limit: 25 });
    const crossTenant = page.items.find((e) => e.action === "admin.tenants.list")!;
    expect(crossTenant.actorId).toBe(carolId);
    expect(crossTenant.actor).toBeNull();
    expect(JSON.stringify(page)).not.toContain(`carol-${stamp}`);
  });

  it("filters by actor", async () => {
    const page = await listAuditEntries(tenantA, { limit: 25, actor: bobId });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]!.action).toBe("apikey.create");
  });

  it("filters by action", async () => {
    const page = await listAuditEntries(tenantA, { limit: 25, action: "auth.login" });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]!.actor).toBe(`alice-${stamp}`);
  });

  it("an actor filter cannot reach across tenants", async () => {
    // carol is Tenant B's user; asking Tenant B for Tenant A's rows by actor id
    // still only returns Tenant B rows.
    const page = await listAuditEntries(tenantB, { limit: 25, actor: carolId });
    expect(page.items).toHaveLength(2);
    expect(page.items.every((e) => e.target !== "key_1")).toBe(true);
  });

  it("paginates by cursor without repeating or dropping a row", async () => {
    const first = await listAuditEntries(tenantA, { limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();

    const second = await listAuditEntries(tenantA, { limit: 2, cursor: first.nextCursor! });
    expect(second.items).toHaveLength(2);

    const third = await listAuditEntries(tenantA, { limit: 2, cursor: second.nextCursor! });
    expect(third.items).toHaveLength(1);
    expect(third.nextCursor).toBeNull();

    const ids = [...first.items, ...second.items, ...third.items].map((e) => e.id);
    expect(new Set(ids).size).toBe(5);
  });

  it("rejects a cursor naming another tenant's row rather than positioning on it", async () => {
    // `forTenant` scopes `where` but not `cursor` — Prisma resolves a cursor
    // with its own unfiltered lookup. Left unguarded, a foreign audit id would
    // never return a foreign ROW, but it would position this tenant's page at
    // that row's `createdAt`: a timestamp oracle for anyone holding the id.
    const tenantBRow = await prisma.auditLog.findFirst({ where: { tenantId: tenantB } });

    await expect(
      listAuditEntries(tenantA, { limit: 2, cursor: tenantBRow!.id }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("rejects a stale cursor rather than returning an empty feed", async () => {
    // A cursor matching no row makes the comparison NULL and the result `[]` —
    // a tenant with plenty of history told "No activity recorded yet".
    await expect(
      listAuditEntries(tenantA, { limit: 2, cursor: "clxxxxxxxxxxxxxxxxxxxxxxx" }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("offers only this tenant's actors and actions as filter options", async () => {
    const opts = await listAuditFilterOptions(tenantA);
    expect(opts.actions).toEqual([
      "admin.tenants.list",
      "apikey.create",
      "auth.login",
      "viewkey.update",
      "webhook.received",
    ]);
    expect(opts.actors.map((a) => a.username)).toEqual([`alice-${stamp}`, `bob-${stamp}`]);
    expect(opts.actors.some((a) => a.username.startsWith("carol"))).toBe(false);
  });
});
