// Shared client+server constants for Demo Replay. NO secrets, NO server-only import.
/** Every id the seed gives its sample payment starts with this (prisma/seed.ts). */
export const SAMPLE_INTENT_PREFIX = "intent_seed_demo_usd_php_";

/** The sample payment's id in an offline seed. */
export const SAMPLE_INTENT_ID = `${SAMPLE_INTENT_PREFIX}0001`;

export const isSampleIntent = (intentId: string): boolean => intentId.startsWith(SAMPLE_INTENT_PREFIX);

/**
 * The intent id for one seed run. The contract records an intent only once
 * (#287), so a seed that submits on-chain needs a new id each time.
 */
export const sampleIntentIdForSeed = (onchain: boolean): string =>
  onchain ? `${SAMPLE_INTENT_PREFIX}${crypto.randomUUID().replaceAll("-", "")}` : SAMPLE_INTENT_ID;

export const BEAT_PACING = {
  decryptRevealMs: 1200,
  payoutDelayMs: 1800, // visible Pending→Settled latency passed to mock-anchor
  pollIntervalMs: 1000,
  pollTimeoutMs: 30000,
  beatGapMs: 800,
} as const;
