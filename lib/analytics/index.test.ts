import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  env: { ENABLE_ANALYTICS: false, POSTHOG_KEY: undefined as string | undefined, POSTHOG_HOST: "https://eu.i.posthog.com", ANALYTICS_EXCLUDED_IDS: [] as string[] },
  warn: vi.fn(),
}));
vi.mock("../env", () => ({ env: h.env }));
vi.mock("../log", () => ({ logger: { warn: h.warn, info: vi.fn(), error: vi.fn() } }));

import { sanitizeProperties, storageLocation, buildCapturePayload, track, ANALYTICS_EVENTS } from "./index";

const fetchMock = vi.fn();
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset().mockResolvedValue({ ok: true, status: 200 });
  h.env.ENABLE_ANALYTICS = false;
  h.env.POSTHOG_KEY = undefined;
  h.env.ANALYTICS_EXCLUDED_IDS = [];
  h.warn.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe("sanitizeProperties", () => {
  it("keeps only allowlisted short identifiers", () => {
    expect(sanitizeProperties({ rail: "pool", method: "wallet", source: "api", role: "finance" })).toEqual({
      rail: "pool", method: "wallet", source: "api", role: "finance",
    });
  });

  it("drops unknown keys, amounts, wallet addresses, emails and free text", () => {
    const out = sanitizeProperties({
      amount: "1200.00",
      email: "someone@example.com",
      address: "GA6N25U5KNP667K6B2HTZH3BQG6AKYNNYS3BWS4FHZ7IV2QWIBI3P6CQ",
      rail: "1200.00",
      method: "someone@example.com",
      source: "GA6N25U5KNP667K6B2HTZH3BQG6AKYNNYS3BWS4FHZ7IV2QWIBI3P6CQ",
      role: "Paid Juan Dela Cruz",
    });
    expect(out).toEqual({});
  });

  it("drops non-string values", () => {
    expect(sanitizeProperties({ rail: 5, method: { a: 1 }, source: null })).toEqual({});
  });
});

describe("buildCapturePayload", () => {
  it("identifies the acting user, groups by tenant and disables IP / geo (#291 scope 3)", () => {
    const p = buildCapturePayload("phc_test", "payment_created", { tenantId: "tenant_1", userId: "user_7" }, { rail: "pool", amount: "9" }, new Date("2026-12-21T00:00:00Z"));
    expect(p).toEqual({
      api_key: "phc_test",
      event: "payment_created",
      distinct_id: "user:user_7",
      timestamp: "2026-12-21T00:00:00.000Z",
      properties: { rail: "pool", $groups: { tenant: "tenant_1" }, $lib: "trexure-server", $ip: null, $geoip_disable: true },
    });
  });

  it("falls back to the tenant as distinct id when no user acted (API key, recipient claim)", () => {
    const p = buildCapturePayload("phc_test", "claim_completed", { tenantId: "tenant_1" }, { method: "bank" });
    expect(p.distinct_id).toBe("tenant:tenant_1");
    expect(p.properties.$groups).toEqual({ tenant: "tenant_1" });
  });
});

describe("track", () => {
  it("does nothing when analytics is off", async () => {
    h.env.POSTHOG_KEY = "phc_test";
    track("signup_completed", { tenantId: "t1" });
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does nothing (and warns once) when on but no key is set", async () => {
    h.env.ENABLE_ANALYTICS = true;
    track("signup_completed", { tenantId: "t1" });
    track("payment_created", { tenantId: "t1" });
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.warn).toHaveBeenCalledTimes(1);
  });

  it("posts one capture to the configured host when on", async () => {
    h.env.ENABLE_ANALYTICS = true;
    h.env.POSTHOG_KEY = "phc_test";
    track("treasury_deposited", { tenantId: "t1" }, { rail: "pool", amount: "50" });
    await flush();
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://eu.i.posthog.com/capture/");
    const body = JSON.parse(init.body);
    expect(body.event).toBe("treasury_deposited");
    expect(body.distinct_id).toBe("tenant:t1");
    expect(body.properties).not.toHaveProperty("amount");
  });

  it("sends nothing about a user or workspace that objected (#327)", async () => {
    Object.assign(h.env, { ENABLE_ANALYTICS: true, POSTHOG_KEY: "phc_test", ANALYTICS_EXCLUDED_IDS: ["u1", "t2"] });
    track("payment_created", { tenantId: "t1", userId: "u1" });
    track("claim_completed", { tenantId: "t2" });
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    track("payment_created", { tenantId: "t1", userId: "u2" });
    await flush();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("never throws when the network call fails", async () => {
    h.env.ENABLE_ANALYTICS = true;
    h.env.POSTHOG_KEY = "phc_test";
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    expect(() => track("claim_completed", { tenantId: "t1" })).not.toThrow();
    await flush();
    expect(h.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "claim_completed" }), "analytics capture failed");
  });

  it("never throws when fetch throws synchronously or returns nothing", async () => {
    h.env.ENABLE_ANALYTICS = true;
    h.env.POSTHOG_KEY = "phc_test";
    fetchMock.mockImplementationOnce(() => { throw new Error("boom"); });
    expect(() => track("employee_added", { tenantId: "t1", userId: "u1" })).not.toThrow();
    fetchMock.mockReturnValueOnce(undefined);
    expect(() => track("employee_added", { tenantId: "t1", userId: "u1" })).not.toThrow();
    await flush(); await flush();
    expect(h.warn).toHaveBeenCalledTimes(2);
  });
});

it("names the place of storage only for PostHog's own clouds", () => {
  expect(storageLocation("https://eu.i.posthog.com")).toBe("the European Union");
  expect(storageLocation("https://us.i.posthog.com")).toBe("the United States");
  expect(storageLocation("https://posthog.example.com")).toBeNull();
  expect(storageLocation("https://eu.posthog.com.example.com")).toBeNull();
});

describe("event catalogue", () => {
  it("matches docs/analytics.md", async () => {
    const { readFileSync } = await import("node:fs");
    const doc = readFileSync(new URL("../../docs/analytics.md", import.meta.url), "utf8");
    for (const e of ANALYTICS_EVENTS) expect(doc).toContain(`\`${e}\``);
  });
});
