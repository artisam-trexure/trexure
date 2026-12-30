import type { PostHog, PostHogConfig } from "posthog-js/dist/module.no-external";
import { replayUrl } from "@/lib/replay/pages";

/** What a replay needs to show the layout. Both come from our code and hold no user data. */
const LAYOUT_ATTRIBUTES = new Set(["class", "_cssText"]); // _cssText: the recorder's copy of a style sheet

/** One length for all, so that the mask does not show how large an amount or how long an id is. */
const fixedMask = (value: string): string => (value === "" ? "" : "****");

/** Words keep their length for the layout; a text with a digit in it does not. */
export const maskText = (text: string): string => (/\d/.test(text) ? fixedMask(text) : text.replace(/\S/g, "*"));

/** Tooltips, links and inline styles can hold names, addresses, ids or figures, so all others are hidden. */
export const maskAttribute = (name: string, value: string): string =>
  LAYOUT_ATTRIBUTES.has(name) ? value : fixedMask(value);

/**
 * The masked recorder (#327). PostHog's code is bundled with ours and loaded only
 * by the first `startRecording`, so before consent there is no script and no
 * request.
 */
export const RECORDER_CONFIG = {
  // Nothing but recordings leaves the browser, whatever else the library has on.
  before_send: (event) => (event?.event === "$snapshot" ? event : null),
  autocapture: false,
  capture_pageview: false,
  capture_pageleave: false,
  capture_performance: false,
  capture_exceptions: false,
  capture_dead_clicks: false,
  capture_heatmaps: false,
  rageclick: false,
  disable_surveys: true,
  disable_external_dependency_loading: true,
  advanced_disable_feature_flags: true,
  person_profiles: "never",
  save_referrer: false,
  save_campaign_params: false,
  persistence: "sessionStorage", // gone with the tab; no cookie
  enable_recording_console_log: false,
  session_recording: {
    maskAllInputs: true,
    maskInputFn: fixedMask,
    maskTextSelector: "*",
    maskTextFn: maskText,
    maskAttributeFn: maskAttribute,
    slimDOMOptions: "all",
    recordHeaders: false,
    recordBody: false,
    recordCrossOriginIframes: false,
    collectFonts: false,
    captureCanvas: { recordCanvas: false },
    maskCapturedNetworkRequestFn: (request) => ({ ...request, name: replayUrl(request.name) }),
  },
} satisfies Partial<PostHogConfig>;

let posthog: PostHog | null = null;
/** What the page wants now; the code may still be loading when that changes. */
let wanted = false;

export async function startRecording(token: string): Promise<void> {
  wanted = true;
  const [{ default: library }] = await Promise.all([
    import("posthog-js/dist/module.no-external"),
    import("posthog-js/dist/lazy-recorder"),
  ]);
  if (!wanted) return;
  if (posthog) {
    posthog.startSessionRecording();
    return;
  }
  posthog = library;
  library.init(token, { ...RECORDER_CONFIG, api_host: `${window.location.origin}/api/replay` });
}

export function stopRecording(): void {
  wanted = false;
  posthog?.stopSessionRecording();
}
