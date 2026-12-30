import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth/session";
import { AppError, problem } from "@/lib/http/problem";
import { replayToken } from "@/lib/analytics/server";

export const dynamic = "force-dynamic";

/**
 * PostHog's remote config, answered here with a fixed one (#327). The real one can
 * switch on console, network and canvas capture from the PostHog dashboard; this
 * way only a code change can.
 */
export async function GET(): Promise<Response> {
  try {
    await requireSession();
    if (!replayToken()) return problem(404, "Not found");
    return NextResponse.json({
      sessionRecording: { endpoint: "/s" },
      supportedCompression: ["gzip-js"],
      hasFeatureFlags: false,
      autocapture_opt_out: true,
      capturePerformance: false,
      heatmaps: false,
      surveys: false,
      siteApps: [],
    });
  } catch (err) {
    if (err instanceof AppError) return problem(err.status, err.title, err.detail);
    throw err;
  }
}
