import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";

const COOKIE = "__Host-trexure_session";
const RECEIVER_COOKIE = "__Host-trexure_receiver_session";
const EMPLOYEE_COOKIE = "__Host-trexure_employee_session";

function req(
  path: string,
  opts: { cookie?: boolean; receiverCookie?: boolean; employeeCookie?: boolean; authorization?: string } = {},
): NextRequest {
  const headers = new Headers();
  const jar: string[] = [];
  if (opts.cookie) jar.push(`${COOKIE}=sometoken`);
  if (opts.receiverCookie) jar.push(`${RECEIVER_COOKIE}=sometoken`);
  if (opts.employeeCookie) jar.push(`${EMPLOYEE_COOKIE}=sometoken`);
  if (jar.length) headers.set("cookie", jar.join("; "));
  if (opts.authorization) headers.set("authorization", opts.authorization);
  return new NextRequest(new URL(`http://localhost:3000${path}`), { headers });
}

describe("middleware", () => {
  it("lets public routes through and stamps security headers", () => {
    const res = middleware(req("/login"));
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(res.headers.get("Strict-Transport-Security")).toContain("max-age=");
    expect(res.headers.get("Content-Security-Policy")).toContain("'nonce-");
    expect(res.headers.get("Content-Security-Policy")).not.toContain("'unsafe-inline' 'self' script");
  });

  it("allows webhook and health routes without a session", () => {
    expect(middleware(req("/api/webhooks/fiat")).status).toBe(200);
    expect(middleware(req("/api/health")).status).toBe(200);
    expect(middleware(req("/api/auth/login")).status).toBe(200);
  });

  it("serves the logo to visitors with no workspace session", () => {
    expect(middleware(req("/logo.png")).status).toBe(200);
    expect(middleware(req("/logo.png", { receiverCookie: true })).status).toBe(200);
  });

  it("serves the privacy page without a session, but not the recording relay (#327)", () => {
    expect(middleware(req("/privacy")).status).toBe(200);
    expect(middleware(req("/api/replay/s")).status).toBe(401);
    expect(middleware(req("/api/replay/array/phc_x/config")).status).toBe(401);
  });

  it("allows the self-serve signup page and API without a session (#33)", () => {
    expect(middleware(req("/signup")).status).toBe(200);
    expect(middleware(req("/api/auth/signup")).status).toBe(200);
  });

  it("lets an emailed team invitation through with no session — the token is the credential (#227)", () => {
    expect(middleware(req("/invite?t=abc")).status).toBe(200);
    expect(middleware(req("/api/team/invitations/accept")).status).toBe(200);
  });

  it("still gates the rest of the team API behind a session", () => {
    expect(middleware(req("/api/team/invitations")).status).toBe(401);
    expect(middleware(req("/settings/team")).status).toBe(307);
  });

  it("redirects an unauthenticated page request to /login", () => {
    const res = middleware(req("/payments"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");
  });

  it("returns 401 problem+json for an unauthenticated API request", () => {
    const res = middleware(req("/api/payments"));
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toContain("application/problem+json");
  });

  it.each(["/api/payments", "/api/payments?limit=5", "/api/payments/pay_1/receipt"])(
    "lets an API-key request reach %s, whose handler checks the key",
    (path) => {
      expect(middleware(req(path, { authorization: "Bearer trx_sk_x" })).status).toBe(200);
      expect(middleware(req(path)).status).toBe(401);
      expect(middleware(req(path, { authorization: "Basic dXNlcjpwYXNz" })).status).toBe(401);
    },
  );

  it.each([
    "/api/keys",
    "/api/payments/pay_1",
    "/api/payments/pay_1/decrypt",
    "/api/payments/pay_1/receipt/extra",
    "/api/payments/a/b/receipt",
    "/api/team/invitations",
  ])("an API key does not open %s", (path) => {
    expect(middleware(req(path, { authorization: "Bearer trx_sk_x" })).status).toBe(401);
  });

  it("an API key does not open a page", () => {
    expect(middleware(req("/payments", { authorization: "Bearer trx_sk_x" })).status).toBe(307);
  });

  it("lets an authenticated request through", () => {
    expect(middleware(req("/payments", { cookie: true })).status).toBe(200);
  });

  // --- Receiver (freelancer) area isolation (P3, #85) ---

  it("lets the receiver login page through without any session", () => {
    expect(middleware(req("/claim/login")).status).toBe(200);
  });

  it("redirects an unauthenticated receiver page to /claim/login", () => {
    const res = middleware(req("/claim"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/claim/login");
  });

  it("lets an emailed claim link through with no session — the token is the credential (#184)", () => {
    // The page authenticates `?t=` itself (revealClaimLink); a login wall here
    // would put an account between a contractor and their pay.
    expect(middleware(req("/claim/access?t=SECRET_TOKEN")).status).toBe(200);
  });

  it("still gates every other receiver page, token-shaped query or not", () => {
    expect(middleware(req("/claim/inbox?t=SECRET_TOKEN")).status).toBe(307);
  });

  it("does NOT accept a tenant session for the receiver area (isolation)", () => {
    const res = middleware(req("/claim", { cookie: true }));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/claim/login");
  });

  it("lets a receiver-session request reach the claim page", () => {
    expect(middleware(req("/claim", { receiverCookie: true })).status).toBe(200);
  });

  it("does NOT accept a receiver session for the tenant app (isolation)", () => {
    const res = middleware(req("/payments", { receiverCookie: true }));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");
  });

  it("lets /api/claim reach its handler (receiver auth enforced there)", () => {
    // Not gated by the tenant session in middleware; handler does requireReceiver.
    expect(middleware(req("/api/claim")).status).toBe(200);
  });

  // --- Employee pay-portal area isolation (#233) ---
  // Three personas, three cookies. Each area checks its own and no other, so
  // there is no request where the wrong persona is "close enough".

  it("lets the employee login page through without any session", () => {
    expect(middleware(req("/portal/login")).status).toBe(200);
  });

  it("lets /portal/activate through — the ?t= token IS the credential", () => {
    expect(middleware(req("/portal/activate?t=sometoken")).status).toBe(200);
  });

  it("redirects an unauthenticated portal page to /portal/login with next", () => {
    const res = middleware(req("/portal"));
    expect(res.status).toBe(307);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname).toBe("/portal/login");
    expect(loc.searchParams.get("next")).toBe("/portal");
  });

  it("lets an employee-session request reach the portal", () => {
    expect(middleware(req("/portal", { employeeCookie: true })).status).toBe(200);
  });

  it("does NOT accept a tenant session for the employee portal (isolation)", () => {
    const res = middleware(req("/portal", { cookie: true }));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/portal/login");
  });

  it("does NOT accept a receiver session for the employee portal (isolation)", () => {
    const res = middleware(req("/portal", { receiverCookie: true }));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/portal/login");
  });

  it("does NOT accept an employee session for the tenant app (isolation)", () => {
    const res = middleware(req("/payments", { employeeCookie: true }));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
  });

  it("does NOT accept an employee session for the receiver area (isolation)", () => {
    const res = middleware(req("/claim", { employeeCookie: true }));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/claim/login");
  });

  it("lets /api/employee/login reach its handler unauthenticated", () => {
    expect(middleware(req("/api/employee/login")).status).toBe(200);
  });

});
