import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Role } from "../../lib/generated/prisma/client";

/** Which role may do what (#336): every role against every guarded action. */
const h = vi.hoisted(() => ({ session: vi.fn(), pastRole: vi.fn(), storeViewKey: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ requireSession: h.session, getSessionUser: h.session }));
// Handlers check the role first and CSRF next, so reaching this means the role was accepted.
vi.mock("@/lib/auth/csrf", () => ({ assertCsrf: h.pastRole }));
vi.mock("@/lib/env", async (original) => {
  const { env } = await original<typeof import("../../lib/env")>();
  return { env: { ...env, ENABLE_POOL_RAIL: true, ENABLE_MOCK_ANCHOR: true, ENABLE_NEW_PAYMENTS: true } };
});
vi.mock("@/lib/hr/employees", async (original) => ({ ...(await original<object>()), getEmployee: h.pastRole, listEmployees: h.pastRole }));
vi.mock("@/lib/hr/advances", async (original) => ({ ...(await original<object>()), computeEligibility: h.pastRole, listAdvances: h.pastRole }));
vi.mock("@/lib/hr/conversions", async (original) => ({ ...(await original<object>()), listConvertibleItems: h.pastRole, listConversions: h.pastRole }));
vi.mock("@/lib/crypto/viewkey", () => ({ storeViewKey: h.storeViewKey, loadViewKey: vi.fn() }));

import { AppError } from "../../lib/http/problem";
import { rotateWebhookSecretAction, saveAnchorConfigAction, saveViewKeyAction } from "../../lib/settings/actions";

const ROLES: Role[] = ["ADMIN", "FINANCE", "HR", "VIEWER"];
const FINANCE = ["ADMIN", "FINANCE"];
const SETTINGS = ["ADMIN"];

type Handler = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
const GUARDED: Array<[method: string, route: string, load: () => Promise<unknown>, allowed: string[]]> = [
  ["POST", "payments", () => import("../../app/api/payments/route"), FINANCE],
  ["POST", "payments/[id]/retry-reconcile", () => import("../../app/api/payments/[id]/retry-reconcile/route"), FINANCE],
  ["POST", "payments/[id]/demo-reset", () => import("../../app/api/payments/[id]/demo-reset/route"), FINANCE],
  ["POST", "mock-anchor/payout", () => import("../../app/api/mock-anchor/payout/route"), FINANCE],
  ["POST", "pool/batch", () => import("../../app/api/pool/batch/route"), FINANCE],
  ["POST", "pool/demo", () => import("../../app/api/pool/demo/route"), FINANCE],
  ["POST", "pool/deposit", () => import("../../app/api/pool/deposit/route"), FINANCE],
  ["POST", "pool/withdraw", () => import("../../app/api/pool/withdraw/route"), FINANCE],
  ["POST", "keys", () => import("../../app/api/keys/route"), SETTINGS],
  ["DELETE", "keys/[id]", () => import("../../app/api/keys/[id]/route"), SETTINGS],
  ["POST", "webhooks/endpoints", () => import("../../app/api/webhooks/endpoints/route"), SETTINGS],
  ["DELETE", "webhooks/endpoints/[id]", () => import("../../app/api/webhooks/endpoints/[id]/route"), SETTINGS],
  ["GET", "hr/employees", () => import("../../app/api/hr/employees/route"), ["ADMIN", "HR"]],
  ["GET", "hr/advances", () => import("../../app/api/hr/advances/route"), ["ADMIN", "FINANCE", "HR"]],
  ["GET", "hr/conversions", () => import("../../app/api/hr/conversions/route"), ["ADMIN", "FINANCE", "HR"]],
  ["GET", "hr/employees/[id]", () => import("../../app/api/hr/employees/[id]/route"), ["ADMIN", "HR"]],
  ["GET", "hr/employees/[id]/advance-eligibility", () => import("../../app/api/hr/employees/[id]/advance-eligibility/route"), ["ADMIN", "FINANCE", "HR"]],
  ["GET", "hr/employees/[id]/convertible", () => import("../../app/api/hr/employees/[id]/convertible/route"), ["ADMIN", "FINANCE", "HR"]],
];

beforeEach(() => {
  vi.resetAllMocks();
  h.pastRole.mockImplementation(() => {
    throw new AppError(418, "Past the role check");
  });
});
const signInAs = (role: Role) => h.session.mockResolvedValue({ id: "u1", tenantId: "t1", role });

describe.each(GUARDED)("%s /api/%s", (method, route, load, allowed) => {
  it.each(ROLES)(`as %s (allowed: ${allowed.join(", ")})`, async (role) => {
    signInAs(role);
    const handler = ((await load()) as Record<string, Handler>)[method]!;
    const req = new Request(`http://localhost/api/${route}`, { method, body: method === "POST" ? "{}" : undefined });
    const res = await handler(req, { params: Promise.resolve({ id: "x1" }) });
    if (allowed.includes(role)) {
      expect(res.status).not.toBe(403);
      expect(h.pastRole).toHaveBeenCalled();
    } else {
      expect(res.status).toBe(403);
      expect((await res.json()).detail).toMatch(/requires one of these roles/);
      expect(h.pastRole).not.toHaveBeenCalled();
    }
  });
});

describe("settings actions", () => {
  const form = () => {
    const f = new FormData();
    f.set("viewKey", "a-new-view-key-0123456789");
    f.set("provider", "mock-anchor");
    f.set("webhookSecret", "s".repeat(40));
    return f;
  };
  it.each(["FINANCE", "HR", "VIEWER"] as const)("%s cannot change the view key, provider or secret", async (role) => {
    signInAs(role);
    for (const action of [saveViewKeyAction, saveAnchorConfigAction, rotateWebhookSecretAction]) {
      expect(await action(null, form())).toEqual({ ok: false, error: "This action requires one of these roles: Admin." });
    }
    expect(h.storeViewKey).not.toHaveBeenCalled();
  });
});

/** Every handler must check a role, or be listed here with the reason it does not need one. */
const NO_ROLE_NEEDED: Record<string, string> = {
  "GET health": "public, no tenant data",
  "GET auth/session": "the caller's own session",
  "POST auth/login": "no session yet",
  "POST auth/logout": "ends the caller's own session",
  "POST auth/signup": "no session yet",
  "POST team/invitations/accept": "the token is the credential",
  "POST claim": "receiver session",
  "GET claim/wallet-icons/[id]": "public wallet logos",
  "POST employee/activate": "the token is the credential",
  "GET employee/advances": "employee session, own data",
  "POST employee/advances": "employee session, own data",
  "GET employee/payslips/[id]/pdf": "employee session, own data",
  "POST employee/login": "no session yet",
  "POST employee/logout": "ends the caller's own session",
  "POST verify/[token]": "the token is the credential",
  "POST webhooks/chain": "HMAC signature",
  "POST webhooks/fiat": "HMAC signature",
  "GET hr/roles": "job titles only, no people or pay",
  "GET hr/advance-policy": "workspace policy, no people or pay",
  "GET hr/conversion-policy": "workspace policy, no people or pay",
  "GET payments": "reading payments, open to every role",
  "GET payments/[id]": "reading payments, open to every role",
  "GET payments/[id]/receipt": "reading payments, open to every role",
  "POST payments/[id]/receipt/pdf": "reading payments, open to every role",
  "POST payments/[id]/decrypt": "reading, open to every role and audited",
  "POST payments/[id]/verify-proof": "reading, open to every role and audited",
  "GET mock-anchor/payouts": "reading the workspace's own payouts, open to every role",
  "GET replay/array/[token]/config": "a fixed answer, no tenant data",
  "POST replay/s": "the caller's own recording, after they accepted it",
  "GET reports/attestation": "proof of payment, open to every role and audited",
};

const HANDLER = /^export (?:async function|const) (GET|POST|PUT|PATCH|DELETE)\b/m;
// The payments route checks the role in its own helper, for signed-in users only.
const ROLE_CHECK = /\b(requireRole|requirePlatformAdmin)\(|\bresolvePaymentsTenant\([^)]*_ROLES\)/;

/** Methods in a route file whose own body (up to its closing brace) has no role check. */
function unguardedMethods(src: string): string[] {
  if (/^export\s*(\{|\*|const\s*\{)/m.test(src)) throw new Error("Export each handler by name, so this test can check it.");
  return src
    .split(new RegExp(`(?=${HANDLER.source})`, "m"))
    .filter((part) => HANDLER.test(part) && !ROLE_CHECK.test(part.split(/^\}/m)[0]!))
    .map((part) => HANDLER.exec(part)![1]!);
}

describe("every handler checks a role or is a listed exception", () => {
  it("in app/api", () => {
    const root = path.resolve(__dirname, "../../app/api");
    const unguarded = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((f) => path.basename(f) === "route.ts")
      .flatMap((f) => {
        const route = path.dirname(f).split(path.sep).join("/");
        return unguardedMethods(readFileSync(path.join(root, f), "utf8")).map((method) => `${method} ${route}`);
      });
    expect(unguarded.sort()).toEqual(Object.keys(NO_ROLE_NEEDED).sort());
  });

  it("sees an unguarded handler next to a guarded one", () => {
    const guarded = "export async function DELETE() {\n  requireRole(await requireSession(), SETTINGS_ROLES);\n}\n";
    const open = "export async function POST() {\n  await requireSession();\n}\n";
    expect(unguardedMethods(guarded + open)).toEqual(["POST"]);
    expect(unguardedMethods(open + guarded)).toEqual(["POST"]);
    expect(unguardedMethods(guarded)).toEqual([]);
  });
});
