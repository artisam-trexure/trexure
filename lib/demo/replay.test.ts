import { describe, it, expect } from "vitest";
import { isSampleIntent, SAMPLE_INTENT_ID, sampleIntentIdForSeed } from "./replay";

describe("sample payment intent ids (#287)", () => {
  it("keeps the fixed id for an offline seed", () => {
    expect(sampleIntentIdForSeed(false)).toBe(SAMPLE_INTENT_ID);
    expect(SAMPLE_INTENT_ID).toBe("intent_seed_demo_usd_php_0001");
  });

  it("gives every on-chain seed a new id that is still the sample", () => {
    const [a, b] = [sampleIntentIdForSeed(true), sampleIntentIdForSeed(true)];
    expect(a).not.toBe(b);
    expect(isSampleIntent(a)).toBe(true);
    expect(isSampleIntent(b)).toBe(true);
  });

  it("does not treat signup samples or real payments as the Demo Replay sample", () => {
    expect(isSampleIntent("intent_seed_demo_0a1b2c3d4e5f60718293a4b5")).toBe(false);
    expect(isSampleIntent("intent_0a1b2c3d")).toBe(false);
  });
});
