import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  env: { ENABLE_SESSION_REPLAY: true, POSTHOG_KEY: "phc_test" as string | undefined, POSTHOG_HOST: "https://ph.test" },
  user: null as { id: string } | null,
  consent: "accepted.u1" as string | undefined,
  limited: null as Response | null,
  fetch: vi.fn(),
}));
vi.mock("@/lib/env", () => ({ env: h.env }));
vi.mock("@/lib/log", () => ({ logger: { warn: vi.fn() } }));
vi.mock("@/lib/auth/rate-limit", () => ({ enforceRateLimit: async () => h.limited }));
vi.mock("@/lib/auth/csrf", async () => {
  // The real check, without the env it signs tokens with.
  return { assertSameOrigin: (headers: Headers) => headers.get("sec-fetch-site") !== "cross-site" };
});
vi.mock("@/lib/auth/session", async () => {
  const { AppError } = await import("@/lib/http/problem");
  return {
    requireSession: async () => {
      if (!h.user) throw new AppError(401, "Unauthorized");
      return h.user;
    },
  };
});
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (n === "trexure_analytics_consent" && h.consent ? { value: h.consent } : undefined) }),
}));

import { GET } from "./array/[token]/config/route";
import { POST } from "./s/route";

const body = new Uint8Array([31, 139, 8, 0, 1, 2, 3]);
const send = (over: { body?: BodyInit; headers?: Record<string, string>; query?: string } = {}) =>
  POST(
    new Request(`http://localhost/api/replay/s${over.query ?? "?compression=gzip-js&ip=1&ver=1&extra=x"}`, {
      method: "POST",
      body: over.body ?? body,
      headers: {
        cookie: "__Host-trexure_session=secret", "x-forwarded-for": "203.0.113.7", "user-agent": "Browser",
        referer: "http://localhost/payments/p1", "content-type": "text/plain", ...over.headers,
      },
    }),
  );

beforeEach(() => {
  Object.assign(h.env, { ENABLE_SESSION_REPLAY: true, POSTHOG_KEY: "phc_test" });
  Object.assign(h, { user: { id: "u1" }, consent: "accepted.u1", limited: null });
  h.fetch.mockReset().mockResolvedValue(new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", h.fetch);
});

describe("POST /api/replay/s", () => {
  it("forwards the body and nothing about the person", async () => {
    const res = await send();
    expect(res.status).toBe(200);
    const [url, init] = h.fetch.mock.calls[0]! as [URL, RequestInit];
    expect(String(url)).toBe("https://ph.test/s/?ip=0&compression=gzip-js");
    expect(init.headers).toEqual({ "content-type": "text/plain" });
    expect(init.body).toEqual(body);
  });

  it.each([
    ["without a session", () => (h.user = null), 401],
    ["before a choice", () => (h.consent = undefined), 403],
    ["after a no", () => (h.consent = "declined.u1"), 403],
    ["with another user's yes", () => (h.consent = "accepted.u2"), 403],
    ["with the flag off", () => (h.env.ENABLE_SESSION_REPLAY = false), 404],
    ["without a PostHog key", () => (h.env.POSTHOG_KEY = undefined), 404],
    ["over the rate limit", () => (h.limited = new Response(null, { status: 429 })), 429],
  ])("refuses %s", async (_name, arrange, status) => {
    arrange();
    expect((await send()).status).toBe(status);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("refuses a cross-site request and a body over 2 MB", async () => {
    expect((await send({ headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect((await send({ body: new Uint8Array(2 * 1024 * 1024 + 1) })).status).toBe(413);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("answers 502 when PostHog refuses or cannot be reached", async () => {
    h.fetch.mockResolvedValueOnce(new Response("secret detail", { status: 400 }));
    const refused = await send();
    expect(refused.status).toBe(502);
    expect(await refused.text()).not.toContain("secret detail");
    h.fetch.mockRejectedValueOnce(new Error("down"));
    expect((await send()).status).toBe(502);
  });
});

describe("GET /api/replay/array/[token]/config", () => {
  it("is a fixed answer that switches nothing else on, and asks PostHog nothing", async () => {
    const config = await (await GET()).json();
    expect(config.sessionRecording).toEqual({ endpoint: "/s" });
    expect(config).toMatchObject({ hasFeatureFlags: false, autocapture_opt_out: true, capturePerformance: false, heatmaps: false });
    expect(h.fetch).not.toHaveBeenCalled();
  });
  it("needs a session and the flag", async () => {
    h.env.ENABLE_SESSION_REPLAY = false;
    expect((await GET()).status).toBe(404);
    h.user = null;
    expect((await GET()).status).toBe(401);
  });
});
