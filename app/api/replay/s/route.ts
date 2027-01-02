import { NextResponse } from "next/server";
import { analyticsConsent, replayToken } from "@/lib/analytics/server";
import { assertSameOrigin } from "@/lib/auth/csrf";
import { enforceRateLimit } from "@/lib/auth/rate-limit";
import { requireSession } from "@/lib/auth/session";
import { env } from "@/lib/env";
import { AppError, problem } from "@/lib/http/problem";
import { logger } from "@/lib/log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Compressed. A full page is well under 1 MB. */
const MAX_BYTES = 2 * 1024 * 1024;
/** The recorder sends at most one request every few seconds, plus one per page. */
const RATE = { limit: 120, windowSec: 60 };

/** The body, or null as soon as it is over the limit. */
async function readLimited(req: Request): Promise<Uint8Array<ArrayBuffer> | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

/**
 * Relay for session recordings (#327), so the browser talks only to our origin and
 * the CSP stays as it is. PostHog gets the recording body and nothing else about
 * the person: no cookies, no IP address, no browser headers.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    const user = await requireSession();
    if (!replayToken()) return problem(404, "Not found");
    // The recorder cannot send our CSRF token; a cross-site page is refused here.
    if (!assertSameOrigin(req.headers)) return problem(403, "Forbidden", "Cross-site request refused");
    if ((await analyticsConsent(user)) !== "accepted") {
      return problem(403, "Forbidden", "Session recording was not accepted");
    }
    const limited = await enforceRateLimit(`replay:${user.id}`, RATE);
    if (limited) return limited;

    const body = await readLimited(req);
    if (!body) return problem(413, "Payload too large");

    const target = new URL("/s/", env.POSTHOG_HOST);
    target.searchParams.set("ip", "0");
    const gzip = new URL(req.url).searchParams.get("compression") === "gzip-js";
    if (gzip) target.searchParams.set("compression", "gzip-js");
    const res = await fetch(target, {
      method: "POST",
      headers: { "content-type": gzip ? "text/plain" : "application/json" },
      body,
      signal: AbortSignal.timeout(10_000),
    }).catch((err: unknown) => {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "session replay relay failed");
      return null;
    });
    if (!res?.ok) {
      if (res) logger.warn({ status: res.status }, "session replay rejected by PostHog");
      return problem(502, "Bad gateway", "The recording could not be delivered");
    }
    return NextResponse.json({ status: 1 });
  } catch (err) {
    if (err instanceof AppError) return problem(err.status, err.title, err.detail);
    throw err;
  }
}
