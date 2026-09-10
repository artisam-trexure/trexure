import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

import { prisma } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { inviteEmployee, activateEmployee } from "./activation";
import { verifyEmployeeCredentials } from "./auth";
import { getPortalProfile, listPortalAdvances } from "./portal";
import { revokeEmployeeSessions, hashToken } from "./session";
import { setEmploymentStatus } from "@/lib/hr/employees";

/**
 * Employee-portal auth against real Postgres (#233).
 *
 * The properties that matter: an activation token works once, an employee reads
 * only their own records, and losing employment loses access.
 */

const stamp = Date.now();
let tenantA: string;
let tenantB: string;
let alice: string; // tenant A, activated
let bob: string; // tenant A, colleague
let carol: string; // tenant B, same email as alice

const mail = (who: string) => `${who}-${stamp}@example.test`;

async function makeEmployee(tenantId: string, name: string, email: string) {
  return prisma.employee.create({
    data: { tenantId, name, email, startDate: new Date("2026-01-01T00:00:00.000Z") },
  });
}

beforeAll(async () => {
  const [a, b] = await Promise.all([
    prisma.tenant.create({ data: { name: `emp-A-${stamp}` } }),
    prisma.tenant.create({ data: { name: `emp-B-${stamp}` } }),
  ]);
  tenantA = a.id;
  tenantB = b.id;

  alice = (await makeEmployee(tenantA, "Alice", mail("alice"))).id;
  bob = (await makeEmployee(tenantA, "Bob", mail("bob"))).id;
  // Same email as Alice, different workspace — the multi-tenant login case.
  carol = (await makeEmployee(tenantB, "Alice Elsewhere", mail("alice"))).id;

  await prisma.compensationPackage.create({
    data: {
      tenantId: tenantA,
      employeeId: alice,
      effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
      items: {
        create: [
          { tenantId: tenantA, type: "BASE_SALARY", label: "Monthly basic", amount: "50000", currency: "PHP" },
        ],
      },
    },
  });
  await prisma.salaryAdvance.create({
    data: { tenantId: tenantA, employeeId: bob, amount: "1000", fee: "10", outstanding: "1010" },
  });
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  await prisma.$disconnect();
});

describe("activation", () => {
  it("stores only the hash of the token, never the token", async () => {
    const token = await inviteEmployee(tenantA, alice);
    const row = await prisma.employeeUser.findUnique({ where: { employeeId: alice } });

    expect(row!.activationTokenHash).toBe(hashToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row!.passwordHash).toBeNull(); // not usable until activated
  });

  it("works exactly once — a replayed token is refused", async () => {
    const token = await inviteEmployee(tenantA, bob);

    await activateEmployee(token, "correct horse battery");
    await expect(activateEmployee(token, "another password 12")).rejects.toMatchObject({ status: 400 });
  });

  it("refuses an expired token with the same message as an unknown one", async () => {
    const token = await inviteEmployee(tenantA, alice);
    await prisma.employeeUser.update({
      where: { employeeId: alice },
      data: { activationExpiresAt: new Date(Date.now() - 1000) },
    });

    const expired = await activateEmployee(token, "a valid password!").catch((e) => e);
    const unknown = await activateEmployee("not-a-real-token", "a valid password!").catch((e) => e);

    expect(expired.status).toBe(400);
    expect(expired.detail).toBe(unknown.detail);
  });

  it("re-inviting rotates the token, invalidating the earlier email", async () => {
    const first = await inviteEmployee(tenantA, alice);
    const second = await inviteEmployee(tenantA, alice);

    expect(second).not.toBe(first);
    await expect(activateEmployee(first, "a valid password!")).rejects.toMatchObject({ status: 400 });
    await expect(activateEmployee(second, "a valid password!")).resolves.toMatchObject({ tenantId: tenantA });
  });

  it("refuses to invite an employee who already set a password", async () => {
    await expect(inviteEmployee(tenantA, alice)).rejects.toMatchObject({ status: 409 });
  });

  it("refuses an employee id from another workspace", async () => {
    await expect(inviteEmployee(tenantB, bob)).rejects.toMatchObject({ status: 404 });
  });
});

describe("credential verification", () => {
  it("signs in the right workspace when two tenants share an email", async () => {
    // Alice activated in tenant A above. Carol is the same email in tenant B.
    const carolToken = await inviteEmployee(tenantB, carol);
    await activateEmployee(carolToken, "tenant b password!!");

    const asA = await verifyEmployeeCredentials(mail("alice"), "a valid password!");
    const asB = await verifyEmployeeCredentials(mail("alice"), "tenant b password!!");

    expect(asA).toMatchObject({ tenantId: tenantA, employeeId: alice });
    expect(asB).toMatchObject({ tenantId: tenantB, employeeId: carol });
  });

  it("returns null for a wrong password, an unknown email and a never-activated account alike", async () => {
    const unactivated = await makeEmployee(tenantA, "Dana", mail("dana"));
    await inviteEmployee(tenantA, unactivated.id);

    expect(await verifyEmployeeCredentials(mail("alice"), "wrong password!!")).toBeNull();
    expect(await verifyEmployeeCredentials(mail("nobody"), "a valid password!")).toBeNull();
    expect(await verifyEmployeeCredentials(mail("dana"), "a valid password!")).toBeNull();
  });

  it("lets an employee ON_LEAVE keep signing in — still employed, still has payslips", async () => {
    // The status where the three call sites used to disagree: sessions were
    // revoked but the next login succeeded, so the revocation was undone by a
    // page refresh. Only TERMINATED loses access now, in all three places.
    const ivy = await makeEmployee(tenantA, "Ivy", mail("ivy"));
    const token = await inviteEmployee(tenantA, ivy.id);
    await activateEmployee(token, "ivy valid password");

    await setEmploymentStatus(tenantA, ivy.id, "ON_LEAVE");
    expect(await verifyEmployeeCredentials(mail("ivy"), "ivy valid password")).toMatchObject({
      employeeId: ivy.id,
    });
  });

  it("does not let a termination at one workspace block the other that still employs them", async () => {
    // Same email, same password, two workspaces, terminated at one. Whichever
    // candidate the query returns first is only row order — the loop must skip
    // the terminated one rather than end on it. This used to fail with the
    // generic "invalid email or password", so nobody could diagnose it either.
    const shared = mail("jo");
    const atA = await makeEmployee(tenantA, "Jo", shared);
    const atB = await makeEmployee(tenantB, "Jo", shared);

    for (const e of [atA, atB]) {
      const token = await inviteEmployee(e.tenantId, e.id);
      await activateEmployee(token, "same password both");
    }
    await prisma.employee.update({ where: { id: atA.id }, data: { status: "TERMINATED" } });

    expect(await verifyEmployeeCredentials(shared, "same password both")).toMatchObject({
      tenantId: tenantB,
      employeeId: atB.id,
    });
  });

  it("refuses a terminated employee — same null as a wrong password", async () => {
    const gone = await makeEmployee(tenantA, "Eve", mail("eve"));
    const token = await inviteEmployee(tenantA, gone.id);
    await activateEmployee(token, "eve valid password");

    await prisma.employee.update({ where: { id: gone.id }, data: { status: "TERMINATED" } });
    expect(await verifyEmployeeCredentials(mail("eve"), "eve valid password")).toBeNull();
  });
});

describe("scoping — an employee reads only their own records", () => {
  const sessionFor = (employeeId: string, tenantId: string) => ({
    employeeUserId: "irrelevant",
    employeeId,
    tenantId,
    email: "irrelevant",
    name: "irrelevant",
  });

  it("returns the employee's own package and nobody else's", async () => {
    const profile = await getPortalProfile(sessionFor(alice, tenantA));
    expect(profile!.name).toBe("Alice");
    expect(profile!.currentPackage!.items[0]!.label).toBe("Monthly basic");
  });

  it("cannot reach a colleague's advances by holding their employeeId", async () => {
    // Bob has an advance; Alice's session must never see it, and the query is
    // driven by the SESSION's employeeId, so there is no id to substitute.
    const alicesAdvances = await listPortalAdvances(sessionFor(alice, tenantA));
    expect(alicesAdvances).toHaveLength(0);

    const bobsAdvances = await listPortalAdvances(sessionFor(bob, tenantA));
    expect(bobsAdvances).toHaveLength(1);
  });

  it("cannot read across tenants even with a real employee id", async () => {
    // A forged session pairing tenant B with tenant A's employee resolves to
    // nothing: both halves must match.
    expect(await getPortalProfile(sessionFor(alice, tenantB))).toBeNull();
    expect(await listPortalAdvances(sessionFor(bob, tenantB))).toHaveLength(0);
  });
});

describe("deactivation", () => {
  it("revokes every session the moment employment ends", async () => {
    const frank = await makeEmployee(tenantA, "Frank", mail("frank"));
    const token = await inviteEmployee(tenantA, frank.id);
    const { employeeUserId } = await activateEmployee(token, "frank valid password");

    await prisma.employeeSession.createMany({
      data: [
        { tenantId: tenantA, employeeUserId, tokenHash: `h1-${stamp}`, expiresAt: new Date(Date.now() + 60_000) },
        { tenantId: tenantA, employeeUserId, tokenHash: `h2-${stamp}`, expiresAt: new Date(Date.now() + 60_000) },
      ],
    });

    const { sessionsRevoked } = await setEmploymentStatus(tenantA, frank.id, "TERMINATED");
    expect(sessionsRevoked).toBe(2);
    expect(await prisma.employeeSession.count({ where: { employeeUserId } })).toBe(0);
  });

  it("leaves sessions alone for ACTIVE and ON_LEAVE alike", async () => {
    // Revoking on ON_LEAVE would be a logout that the next login undoes — worse
    // than either answer, because it looks like access ended and behaves like
    // it did not.
    for (const [name, status] of [
      ["Grace", "ACTIVE"],
      ["Hana", "ON_LEAVE"],
    ] as const) {
      const employee = await makeEmployee(tenantA, name, mail(name.toLowerCase()));
      const token = await inviteEmployee(tenantA, employee.id);
      const { employeeUserId } = await activateEmployee(token, `${name} valid password`);
      await prisma.employeeSession.create({
        data: {
          tenantId: tenantA,
          employeeUserId,
          tokenHash: `h-${name}-${stamp}`,
          expiresAt: new Date(Date.now() + 60_000),
        },
      });

      const result = await setEmploymentStatus(tenantA, employee.id, status);
      expect(result.sessionsRevoked).toBe(0);
      expect(await prisma.employeeSession.count({ where: { employeeUserId } })).toBe(1);

      expect(await revokeEmployeeSessions(employee.id)).toBe(1);
    }
  });

  it("refuses to change an employee in another workspace", async () => {
    await expect(setEmploymentStatus(tenantB, alice, "TERMINATED")).rejects.toMatchObject({ status: 404 });
  });
});

describe("logging", () => {
  it("never writes a token or password into the log", async () => {
    const { logger } = await import("@/lib/log");
    const seen: unknown[] = [];
    const spy = vi.spyOn(logger, "info").mockImplementation((...args: unknown[]) => {
      seen.push(args);
      return undefined as never;
    });

    const helen = await makeEmployee(tenantA, "Helen", mail("helen"));
    const token = await inviteEmployee(tenantA, helen.id);
    await activateEmployee(token, "helen valid password");

    const dumped = JSON.stringify(seen);
    expect(dumped).not.toContain(token);
    expect(dumped).not.toContain("helen valid password");
    spy.mockRestore();
  });
});
