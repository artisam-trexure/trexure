import { describe, it, expect, afterEach, vi } from "vitest";

// lib/env parses process.env at import time, so exercise the schema default by
// clearing the var and re-importing the module in isolation.
describe("env ENABLE_NEW_PAYMENTS default", () => {
  const original = process.env.ENABLE_NEW_PAYMENTS;

  afterEach(() => {
    if (original === undefined) delete process.env.ENABLE_NEW_PAYMENTS;
    else process.env.ENABLE_NEW_PAYMENTS = original;
    vi.resetModules();
  });

  it("defaults to true so the SPEC's primary flow ships enabled (#40)", async () => {
    delete process.env.ENABLE_NEW_PAYMENTS;
    vi.resetModules();
    const { env } = await import("../../lib/env");
    expect(env.ENABLE_NEW_PAYMENTS).toBe(true);
  });

  it("still honors an explicit false (kept as a deploy-time kill switch)", async () => {
    process.env.ENABLE_NEW_PAYMENTS = "false";
    vi.resetModules();
    const { env } = await import("../../lib/env");
    expect(env.ENABLE_NEW_PAYMENTS).toBe(false);
  });
});

describe("env ZK_PROVING", () => {
  const original = process.env.ZK_PROVING;

  afterEach(() => {
    if (original === undefined) delete process.env.ZK_PROVING;
    else process.env.ZK_PROVING = original;
    vi.resetModules();
  });

  it("defaults to 'live' so user-created payments carry a real commitment (#46)", async () => {
    delete process.env.ZK_PROVING;
    vi.resetModules();
    const { env } = await import("../../lib/env");
    expect(env.ZK_PROVING).toBe("live");
  });

  it("honors an explicit 'fallback' (offline/CI escape hatch)", async () => {
    process.env.ZK_PROVING = "fallback";
    vi.resetModules();
    const { env } = await import("../../lib/env");
    expect(env.ZK_PROVING).toBe("fallback");
  });

  it("rejects an unknown value (validated enum, not raw process.env)", async () => {
    process.env.ZK_PROVING = "sorta";
    vi.resetModules();
    await expect(import("../../lib/env")).rejects.toThrow(/ZK_PROVING/);
  });
});

describe("env SETTLEMENT_MAX_SLIPPAGE_BPS", () => {
  const original = process.env.SETTLEMENT_MAX_SLIPPAGE_BPS;

  afterEach(() => {
    if (original === undefined) delete process.env.SETTLEMENT_MAX_SLIPPAGE_BPS;
    else process.env.SETTLEMENT_MAX_SLIPPAGE_BPS = original;
    vi.resetModules();
  });

  it("defaults to 100 (1%)", async () => {
    delete process.env.SETTLEMENT_MAX_SLIPPAGE_BPS;
    vi.resetModules();
    const { env } = await import("../../lib/env");
    expect(env.SETTLEMENT_MAX_SLIPPAGE_BPS).toBe(100);
  });

  it.each(["1", "500"])("accepts %s", async (value) => {
    process.env.SETTLEMENT_MAX_SLIPPAGE_BPS = value;
    vi.resetModules();
    const { env } = await import("../../lib/env");
    expect(env.SETTLEMENT_MAX_SLIPPAGE_BPS).toBe(Number(value));
  });

  it.each(["0", "501", "-1", "1.5", "1%", ""])("stops the app at start on %j", async (value) => {
    process.env.SETTLEMENT_MAX_SLIPPAGE_BPS = value;
    vi.resetModules();
    await expect(import("../../lib/env")).rejects.toThrow(/SETTLEMENT_MAX_SLIPPAGE_BPS must be/);
  });
});

describe("env USDC settlement (#321)", () => {
  const keys = ["ENABLE_USDC_SETTLEMENT", "SETTLEMENT_ACCOUNT"] as const;
  const original = keys.map((k) => process.env[k]);
  const load = async (values: Partial<Record<(typeof keys)[number], string>>) => {
    for (const k of keys) {
      if (values[k] === undefined) delete process.env[k];
      else process.env[k] = values[k];
    }
    vi.resetModules();
    return (await import("../../lib/env")).env;
  };
  const ACCOUNT = "GAVWORJ3MNW6W6CQ7MDQMPWZCVSXVPSC7ANWK4SB6VVA3H3L5FSHCPCU";

  afterEach(() => {
    keys.forEach((k, i) => {
      if (original[i] === undefined) delete process.env[k];
      else process.env[k] = original[i];
    });
    vi.resetModules();
  });

  it("is off by default and then needs no account", async () => {
    const env = await load({});
    expect(env.ENABLE_USDC_SETTLEMENT).toBe(false);
    expect(env.SETTLEMENT_ACCOUNT).toBeUndefined();
  });

  it("accepts the flag with an account", async () => {
    await expect(load({ ENABLE_USDC_SETTLEMENT: "true", SETTLEMENT_ACCOUNT: ACCOUNT })).resolves.toMatchObject({
      ENABLE_USDC_SETTLEMENT: true, SETTLEMENT_ACCOUNT: ACCOUNT,
    });
  });

  it("stops the app when the flag is on without an account, or the account is invalid", async () => {
    await expect(load({ ENABLE_USDC_SETTLEMENT: "true" })).rejects.toThrow(/SETTLEMENT_ACCOUNT is required/);
    await expect(load({ SETTLEMENT_ACCOUNT: "SNOTANADDRESS" })).rejects.toThrow(/must be a G… account id/);
  });
});
