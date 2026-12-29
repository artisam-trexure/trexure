import { NextResponse, type NextRequest } from "next/server";
import { RECEIVER_SESSION_COOKIE_NAME } from "@/lib/receiver/cookie";
import { EMPLOYEE_SESSION_COOKIE_NAME } from "@/lib/employee/cookie";

// Public = no session required. Webhooks are HMAC-authed in their handlers.
// `/invite` and its accept endpoint are public because the `?t=` token IS the
// credential (#227) — the page resolves it itself via `authorizeInvitation`, the
// same shape as `/claim/access` below. An invitee has no session yet by
// definition, so a session gate here would make the invite unusable.
const PUBLIC_EXACT = new Set([
  "/login",
  "/signup",
  "/invite",
  "/api/auth/login",
  "/api/auth/signup",
  "/api/team/invitations/accept",
  "/api/health",
  // The brand mark and favicon, shown on every logged-out and claim/portal page.
  "/logo.png",
  // What is measured, in plain words (#327). Holds no account data, and people must
  // be able to read it before they sign up.
  "/privacy",
]);

function isPublic(pathname: string): boolean {
  if (PUBLIC_EXACT.has(pathname)) return true;
  if (pathname.startsWith("/api/webhooks/")) return true;
  // Verifiable disclosure links (#128): the no-login auditor page and its
  // on-chain verify action authenticate by the URL token in their own handlers,
  // so the tenant session gate must not block them.
  if (pathname.startsWith("/verify/") || pathname.startsWith("/api/verify/")) return true;
  return false;
}

// The public API: the only routes whose handlers accept a tenant API key instead
// of a session. A Bearer header gets a request as far as the handler, which looks
// the key up and answers 401 itself; nothing here trusts the header. Add a route
// only when its handler calls `resolveApiKey` or `requireApiKey`.
const API_KEY_ROUTES = [/^\/api\/payments$/, /^\/api\/payments\/[^/]+\/receipt$/];

function isApiKeyRequest(req: NextRequest): boolean {
  const { pathname } = req.nextUrl;
  return (
    (req.headers.get("authorization") ?? "").startsWith("Bearer ") &&
    API_KEY_ROUTES.some((route) => route.test(pathname))
  );
}

// Receiver (freelancer) area (P3, #85) — gated by the RECEIVER session, NOT the
// tenant session, so the two personas stay isolated. `/api/claim` enforces
// receiver auth in its handler (requireReceiver), so middleware just lets it
// reach the handler rather than applying the tenant gate.
// `/claim/access` is public because the `?t=` token in the URL IS the credential
// (#184) — the page authenticates it itself via `revealClaimLink`, exactly like
// the no-login disclosure pages above. Forcing a login here was the last thing
// standing between a contractor and their pay.
const RECEIVER_PUBLIC_EXACT = new Set(["/claim/login", "/claim/register", "/claim/access"]);

function isReceiverArea(pathname: string): boolean {
  return (
    pathname === "/claim" ||
    pathname.startsWith("/claim/") ||
    pathname === "/api/claim" ||
    pathname.startsWith("/api/claim/")
  );
}

// Employee pay portal (#233) — the THIRD persona area, gated by the EMPLOYEE
// session and by nothing else. A tenant `User` session opens the workspace, a
// `Receiver` session opens /claim, and neither opens /portal: each area checks
// its own cookie and no other, so there is no path where the wrong persona is
// "close enough". `/api/employee/*` enforces its own auth in the handlers
// (login and activate are unauthenticated by definition), so middleware lets
// those through to be answered properly rather than redirected.
// `/portal/activate` is public because the `?t=` token IS the credential — an
// employee setting their first password has no session yet, exactly like
// `/invite` and `/claim/access`.
const EMPLOYEE_PUBLIC_EXACT = new Set(["/portal/login", "/portal/activate"]);

function isEmployeeArea(pathname: string): boolean {
  return (
    pathname === "/portal" ||
    pathname.startsWith("/portal/") ||
    pathname === "/api/employee" ||
    pathname.startsWith("/api/employee/")
  );
}

function makeNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function applySecurityHeaders(res: NextResponse, nonce: string): void {
  const csp = [
    `default-src 'self'`,
    // No inline scripts. Dev-only 'unsafe-eval': React dev mode needs eval()
    // for debugging features; production React never uses it, so prod stays strict.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'unsafe-inline'`,                    // styles only; not scripts
    `img-src 'self' data:`,
    `font-src 'self'`,
    `connect-src 'self'`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    `frame-ancestors 'none'`,
  ].join("; ");
  res.headers.set("Content-Security-Policy", csp);
  res.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
}

export function middleware(req: NextRequest): NextResponse {
  const { pathname } = req.nextUrl;
  const nonce = makeNonce();
  const cookieName = process.env.SESSION_COOKIE_NAME || "__Host-trexure_session";
  const hasSession = Boolean(req.cookies.get(cookieName)?.value);
  const hasReceiverSession = Boolean(req.cookies.get(RECEIVER_SESSION_COOKIE_NAME)?.value);
  const hasEmployeeSession = Boolean(req.cookies.get(EMPLOYEE_SESSION_COOKIE_NAME)?.value);

  let res: NextResponse;

  if (isEmployeeArea(pathname)) {
    const needsEmployee = !pathname.startsWith("/api/") && !EMPLOYEE_PUBLIC_EXACT.has(pathname);
    if (needsEmployee && !hasEmployeeSession) {
      const target = pathname + req.nextUrl.search;
      const url = req.nextUrl.clone();
      url.pathname = "/portal/login";
      url.search = "";
      url.searchParams.set("next", target);
      res = NextResponse.redirect(url);
    } else {
      const requestHeaders = new Headers(req.headers);
      requestHeaders.set("x-nonce", nonce);
      res = NextResponse.next({ request: { headers: requestHeaders } });
    }
    applySecurityHeaders(res, nonce);
    return res;
  }

  if (isReceiverArea(pathname)) {
    // Receiver-gated area. API paths defer to the handler's requireReceiver;
    // the login/register pages are public; every other page needs the receiver
    // session (a tenant `User` session grants nothing here).
    const needsReceiver =
      !pathname.startsWith("/api/") && !RECEIVER_PUBLIC_EXACT.has(pathname);
    if (needsReceiver && !hasReceiverSession) {
      // Preserve the full path + query so an emailed claim link (#81,
      // /claim/access?t=…) survives the login round-trip. Rebuild the query
      // cleanly so the original params (e.g. the token) don't leak onto the
      // login URL alongside `next`.
      const target = pathname + req.nextUrl.search;
      const url = req.nextUrl.clone();
      url.pathname = "/claim/login";
      url.search = "";
      url.searchParams.set("next", target);
      res = NextResponse.redirect(url);
    } else {
      const requestHeaders = new Headers(req.headers);
      requestHeaders.set("x-nonce", nonce);
      res = NextResponse.next({ request: { headers: requestHeaders } });
    }
    applySecurityHeaders(res, nonce);
    return res;
  }

  if (!isPublic(pathname) && !hasSession && !isApiKeyRequest(req)) {
    // Presence gate only — full identity/role validation happens in route handlers
    // / RSC via requireSession / requireRole (AGENT §5: no DB in edge middleware).
    if (pathname.startsWith("/api/")) {
      res = NextResponse.json(
        { type: "about:blank", title: "Unauthorized", status: 401, detail: "Authentication required." },
        { status: 401, headers: { "content-type": "application/problem+json" } },
      );
    } else {
      const url = req.nextUrl.clone();
      url.pathname = "/login";
      url.searchParams.set("next", pathname);
      res = NextResponse.redirect(url);
    }
  } else {
    // Forward the nonce so RSC can attach it to any <script>.
    const requestHeaders = new Headers(req.headers);
    requestHeaders.set("x-nonce", nonce);
    res = NextResponse.next({ request: { headers: requestHeaders } });
  }

  applySecurityHeaders(res, nonce);
  return res;
}

export const config = {
  // Run on everything except Next static assets / image optimizer / favicon / public fonts.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|fonts/).*)"],
};
