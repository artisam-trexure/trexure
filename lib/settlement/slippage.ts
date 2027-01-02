/**
 * Slippage policy for the settlement leg (#320): how much less than the quote
 * may arrive. Pure arithmetic on integer stroops; the limit itself is
 * SETTLEMENT_MAX_SLIPPAGE_BPS in lib/env.ts.
 *
 * The limit is relative to the exchange's own quote. It bounds what changes
 * between quoting and sending; it does not say whether the quote was fair.
 */
import { fromStroops, toStroops } from "./path-payment";

/** Bounds of the limit, in basis points (1 bp = 0.01%). */
export const MIN_SLIPPAGE_BPS = 1;
export const MAX_SLIPPAGE_BPS = 500;

const BPS = 10_000n;
/** Slippage has the same 7 decimal places as an amount. */
const SCALE = 10_000_000n;

/** Division of a non-negative number, rounded up. */
const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

/**
 * The least of `amount` that may arrive under a limit of `bps`. Rounded up to
 * the stroop, so rounding never loosens the limit. Decimal string, 7 places.
 */
export function minReceived(amount: string, bps: number): string {
  if (!Number.isInteger(bps) || bps < MIN_SLIPPAGE_BPS || bps > MAX_SLIPPAGE_BPS) {
    throw new RangeError(
      `Slippage limit must be a whole number of basis points from ${MIN_SLIPPAGE_BPS} to ${MAX_SLIPPAGE_BPS}, got ${bps}`,
    );
  }
  return fromStroops(ceilDiv(toStroops(amount) * (BPS - BigInt(bps)), BPS));
}

/**
 * `(expected − received) / expected` as a decimal string, 7 places: "0.0100000"
 * is 1% less than expected, a negative value means more arrived. Rounded up, so
 * a loss is never understated.
 */
export function slippageOf(expected: string, received: string): string {
  const want = toStroops(expected);
  const lost = (want - toStroops(received)) * SCALE;
  // BigInt division truncates toward zero, which already rounds a negative up.
  const ratio = lost > 0n ? ceilDiv(lost, want) : lost / want;
  return ratio < 0n ? `-${fromStroops(-ratio)}` : fromStroops(ratio);
}
