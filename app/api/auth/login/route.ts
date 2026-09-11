import { NextResponse } from "next/server";
import { loginSchema } from "@/lib/validation/auth";
import { prisma } from "@/lib/db";
import { verifyPassword, getDummyHash } from "@/lib/auth/password";
import { createSession } from "@/lib/auth/session";
import { rateLimit } from "@/lib/auth/rate-limit";
import { assertSameSiteForSessionMint } from "@/lib/auth/csrf";
import { problem, AppError } from "@/lib/http/problem";
import { logger } from "@/lib/log";

export async function POST(req: Request): Promise<Response> {
  // Login-CSRF (#237): this endpoint mints the tenant session cookie, so a
  // cross-site POST must be refused even though the credential is in the body.
  try {
    assertSameSiteForSessionMint(req);
  } catch (err) {
    if (err instanceof AppError) return problem(err.status, err.title, err.detail);
    throw err;
  }
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return problem(400, "Bad Request", "Request body must be valid JSON.");
  }

  const parsed = loginSchema.safeParse(raw);
  if (!parsed.success) {
    return problem(400, "Bad Request", "Invalid login payload.");
  }
  const { username, password } = parsed.data;

  // Throttle per-IP and per-username.
  const [ipLimit, userLimit] = await Promise.all([
    rateLimit(`login:ip:${ip}`, { limit: 10, windowSec: 300 }),
    rateLimit(`login:user:${username}`, { limit: 5, windowSec: 300 }),
  ]);
  if (!ipLimit.allowed || !userLimit.allowed) {
    const retryAfter = Math.max(ipLimit.retryAfterSec, userLimit.retryAfterSec);
    const res = problem(429, "Too Many Requests", "Too many login attempts. Try again later.");
    res.headers.set("Retry-After", String(retryAfter));
    return res;
  }

  const user = await prisma.user.findUnique({ where: { username } });
  // Always run a verify (real hash or dummy) to keep timing uniform — no user enumeration.
  const hash = user?.passwordHash ?? (await getDummyHash());
  const ok = await verifyPassword(hash, password);

  // A deactivated member (#227) gets the same 401 as a bad password — the
  // response must not confirm that the account exists but is switched off.
  if (!user || !ok || user.deactivatedAt) {
    logger.warn({ ip }, "auth.login.failed"); // never log username/password
    return problem(401, "Unauthorized", "Invalid username or password.");
  }

  await createSession(user.id, ip, req.headers.get("user-agent") ?? undefined);
  await prisma.auditLog.create({
    data: { tenantId: user.tenantId, userId: user.id, action: "auth.login", ip },
  });
  logger.info({ userId: user.id, ip }, "auth.login.success");

  return NextResponse.json({ ok: true });
}
