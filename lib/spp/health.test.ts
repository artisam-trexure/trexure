import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  sppOverview: vi.fn(),
  envMock: { ENABLE_SPP_RAIL: true, SPP_POOL_CONTRACT_ID: "CPOOL" },
}));
vi.mock("@/lib/spp/cli", () => ({ sppOverview: h.sppOverview }));
vi.mock("@/lib/spp/reconcile", () => ({ countLockedPayouts: vi.fn().mockResolvedValue(0) }));
vi.mock("@/lib/env", () => ({ env: h.envMock }));
vi.mock("@/lib/log", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { sppHealth, _resetSppHealthCache, HEALTH_TIMEOUT_MS, HEALTH_TTL_MS } from "@/lib/spp/health";

const ok = { registered: true, pools: [{ pool_contract_id: "CPOOL" }] };

beforeEach(() => {
  vi.clearAllMocks();
  _resetSppHealthCache();
  h.envMock.ENABLE_SPP_RAIL = true;
});

describe("sppHealth (#267)", () => {
  it("is null when the rail is off — not a dependency, never probes", async () => {
    h.envMock.ENABLE_SPP_RAIL = false;
    expect(await sppHealth()).toBeNull();
    expect(h.sppOverview).not.toHaveBeenCalled();
  });

  it("is true when the operator is registered and the configured pool is listed, with a SHORT ceiling", async () => {
    h.sppOverview.mockResolvedValue(ok);
    expect(await sppHealth()).toBe(true);
    expect(h.sppOverview).toHaveBeenCalledWith({ timeoutMs: HEALTH_TIMEOUT_MS });
    expect(HEALTH_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });

  it("is false when unregistered, when the pool is missing, or when the CLI fails", async () => {
    h.sppOverview.mockResolvedValue({ registered: false, pools: [{ pool_contract_id: "CPOOL" }] });
    expect(await sppHealth()).toBe(false);
    _resetSppHealthCache();
    h.sppOverview.mockResolvedValue({ registered: true, pools: [] });
    expect(await sppHealth()).toBe(false);
    _resetSppHealthCache();
    h.sppOverview.mockRejectedValue(new Error("RPC_SYNC_GAP"));
    expect(await sppHealth()).toBe(false);
  });

  it("shares ONE spp invocation across concurrent probes", async () => {
    let resolve!: (v: unknown) => void;
    h.sppOverview.mockReturnValue(new Promise((r) => (resolve = r)));
    const probes = Promise.all([sppHealth(), sppHealth(), sppHealth()]);
    expect(h.sppOverview).toHaveBeenCalledTimes(1);
    resolve(ok);
    expect(await probes).toEqual([true, true, true]);
  });

  it("caches the result for the TTL and re-probes after it", async () => {
    let t = 1_000_000;
    const now = () => t;
    h.sppOverview.mockResolvedValue(ok);
    await sppHealth({ now });
    await sppHealth({ now });
    expect(h.sppOverview).toHaveBeenCalledTimes(1);
    t += HEALTH_TTL_MS + 1;
    await sppHealth({ now });
    expect(h.sppOverview).toHaveBeenCalledTimes(2);
  });

  it("returns the last known value when a probe times out (a slow sync is not 'down')", async () => {
    let t = 1_000_000;
    const now = () => t;
    h.sppOverview.mockResolvedValueOnce(ok);
    expect(await sppHealth({ now })).toBe(true);
    t += HEALTH_TTL_MS + 1;
    h.sppOverview.mockRejectedValueOnce(new Error("spp overview timed out after 10000 ms"));
    expect(await sppHealth({ now })).toBe(true);
  });
});
