/**
 * Path-payment client, part 1: quotes through Stellar's built-in exchange (#286).
 *
 * Asks Horizon's `/paths/strict-send` ("I send exactly X, how much arrives?")
 * and `/paths/strict-receive` ("exactly Y must arrive, how much do I send?")
 * and returns the best path with its expected amounts and implied rate. The
 * order books and AMM pools Horizon searches are the network's own exchange,
 * so this is a live quote, not the demo table in `lib/fx.ts`.
 *
 * Read-only: nothing is signed or submitted here (sending is #290). Testnet only.
 * Pure of env at import time, so it can be unit-tested with recorded responses;
 * the Horizon URL defaults to STELLAR_HORIZON_URL, read lazily.
 */
import { AppError } from "../http/problem";
import {
  assetFromHorizon,
  assetLabel,
  assetQueryParams,
  assetToString,
  InvalidAssetError,
  parseAsset,
  plainAmount,
  usdc,
  type SettlementAsset,
} from "./assets";

export type PathQuote = {
  mode: "strict-send" | "strict-receive";
  sendAsset: SettlementAsset;
  destAsset: SettlementAsset;
  /** Decimal string, 7 places (Horizon's precision). */
  sendAmount: string;
  /** Decimal string, 7 places. */
  destAmount: string;
  /** Intermediate hops (empty = the two assets trade directly). */
  path: SettlementAsset[];
  /** destAmount / sendAmount: destination units per one source unit, 7 places. */
  rate: string;
};

export type QuoteOptions = {
  /** Horizon base URL; defaults to env.STELLAR_HORIZON_URL. */
  horizonUrl?: string;
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
};

type AssetInput = SettlementAsset | string;

export class NoPathError extends AppError {
  constructor(sendAsset: SettlementAsset, destAsset: SettlementAsset, amount: string, mode: PathQuote["mode"]) {
    const [from, to] = [assetLabel(sendAsset), assetLabel(destAsset)];
    const exact = plainAmount(amount);
    const wanted = mode === "strict-send" ? `${exact} ${from} to ${to}` : `${from} to ${exact} ${to}`;
    super(
      422,
      "No exchange path",
      `Stellar's exchange cannot convert ${wanted} right now, so nothing was sent.`,
    );
    this.name = "NoPathError";
  }
}

export class HorizonQuoteError extends AppError {
  /** `status` is Horizon's HTTP status, or null when it could not be reached. */
  constructor(status: number | null, detail: string) {
    super(
      502,
      "Exchange quote failed",
      status === null ? `Could not reach Horizon: ${detail}` : `Horizon answered ${status}: ${detail}`,
    );
    this.name = "HorizonQuoteError";
  }
}

const STROOPS = 10_000_000n;
/** Stellar amounts are signed 64-bit stroops. */
const MAX_STROOPS = 9_223_372_036_854_775_807n;
const HORIZON_TIMEOUT_MS = 10_000;
const AMOUNT = /^\d+(\.\d{1,7})?$/;

/** Decimal string (≤ 7 places) → stroops. Throws on malformed, non-positive or too large input. */
export function toStroops(amount: string): bigint {
  if (!AMOUNT.test(amount)) {
    throw new AppError(422, "Invalid amount", `"${amount}" must be a positive decimal with at most 7 decimal places.`);
  }
  const [whole, frac = ""] = amount.split(".");
  const stroops = BigInt(whole!) * STROOPS + BigInt(frac.padEnd(7, "0"));
  if (stroops <= 0n) throw new AppError(422, "Invalid amount", "Amount must be greater than zero.");
  if (stroops > MAX_STROOPS) {
    throw new AppError(422, "Invalid amount", `Amount exceeds Stellar's maximum of ${fromStroops(MAX_STROOPS)}.`);
  }
  return stroops;
}

/** Stroops → decimal string, 7 places. */
export const fromStroops = (s: bigint): string => `${s / STROOPS}.${(s % STROOPS).toString().padStart(7, "0")}`;

/** dest/send to 7 places, rounded down (never overstates what arrives). */
export function impliedRate(sendAmount: string, destAmount: string): string {
  return fromStroops((toStroops(destAmount) * STROOPS) / toStroops(sendAmount));
}

const asAsset = (a: AssetInput): SettlementAsset => (typeof a === "string" ? parseAsset(a) : a);

async function horizonPaths(
  endpoint: "strict-send" | "strict-receive",
  params: Record<string, string>,
  opts: QuoteOptions,
): Promise<Array<Record<string, unknown>>> {
  const base = opts.horizonUrl ?? (await import("../env")).env.STELLAR_HORIZON_URL;
  const url = `${base.replace(/\/$/, "")}/paths/${endpoint}?${new URLSearchParams(params).toString()}`;
  // The signal covers reading the body as well as connecting.
  const signal = AbortSignal.timeout(HORIZON_TIMEOUT_MS);
  const unreachable = (err: unknown): never => {
    throw new HorizonQuoteError(null, err instanceof Error ? err.message : String(err));
  };
  const res = await (opts.fetchImpl ?? fetch)(url, { headers: { accept: "application/json" }, signal }).catch(unreachable);
  const text = await res.text().catch(unreachable);
  const body = parseJson(text) as {
    _embedded?: { records?: Array<Record<string, unknown>> };
    detail?: string;
    extras?: { reason?: string };
  } | null;
  if (!res.ok) {
    throw new HorizonQuoteError(res.status, body?.extras?.reason ?? body?.detail ?? res.statusText);
  }
  // Only a real empty list means "no path"; anything else is a failed quote.
  const records = body?._embedded?.records;
  if (!Array.isArray(records)) throw new HorizonQuoteError(res.status, "unexpected response body");
  return records;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Whether a Horizon record carries two usable amounts (a zero amount is not a quote). */
const hasUsableAmounts = (rec: Record<string, unknown>): boolean =>
  [rec.source_amount, rec.destination_amount].every((a) => typeof a === "string" && AMOUNT.test(a) && /[1-9]/.test(a));

const toQuote = (
  mode: PathQuote["mode"],
  rec: Record<string, unknown>,
  sendAsset: SettlementAsset,
  destAsset: SettlementAsset,
): PathQuote => {
  const sendAmount = fromStroops(toStroops(String(rec.source_amount)));
  const destAmount = fromStroops(toStroops(String(rec.destination_amount)));
  const path = ((rec.path as Array<Record<string, unknown>>) ?? []).map((p) => assetFromHorizon(p));
  return { mode, sendAsset, destAsset, sendAmount, destAmount, path, rate: impliedRate(sendAmount, destAmount) };
};

const sameAsset = (a: SettlementAsset, b: SettlementAsset) => assetToString(a) === assetToString(b);

/**
 * Send exactly `sendAmount` of `sendAsset`: the path that delivers the MOST
 * `destAsset`. Throws NoPathError when the exchange has none.
 */
export async function quoteStrictSend(
  args: { sendAsset: AssetInput; sendAmount: string; destAsset: AssetInput },
  opts: QuoteOptions = {},
): Promise<PathQuote> {
  const sendAsset = asAsset(args.sendAsset);
  const destAsset = asAsset(args.destAsset);
  toStroops(args.sendAmount);
  const records = await horizonPaths(
    "strict-send",
    {
      ...assetQueryParams("source", sendAsset),
      source_amount: args.sendAmount,
      destination_assets: assetToString(destAsset),
    },
    opts,
  );
  const quotes = records
    .filter((r) => hasUsableAmounts(r) && sameAsset(assetFromHorizon(r, "destination"), destAsset))
    .map((r) => toQuote("strict-send", r, sendAsset, destAsset));
  if (quotes.length === 0) throw new NoPathError(sendAsset, destAsset, args.sendAmount, "strict-send");
  return quotes.reduce((best, q) => (toStroops(q.destAmount) > toStroops(best.destAmount) ? q : best));
}

/**
 * Deliver exactly `destAmount` of `destAsset`: the path that costs the LEAST
 * `sendAsset`. Throws NoPathError when the exchange has none.
 */
export async function quoteStrictReceive(
  args: { sendAsset: AssetInput; destAsset: AssetInput; destAmount: string },
  opts: QuoteOptions = {},
): Promise<PathQuote> {
  const sendAsset = asAsset(args.sendAsset);
  const destAsset = asAsset(args.destAsset);
  toStroops(args.destAmount);
  const records = await horizonPaths(
    "strict-receive",
    {
      source_assets: assetToString(sendAsset),
      ...assetQueryParams("destination", destAsset),
      destination_amount: args.destAmount,
    },
    opts,
  );
  const quotes = records
    .filter((r) => hasUsableAmounts(r) && sameAsset(assetFromHorizon(r, "source"), sendAsset))
    .map((r) => toQuote("strict-receive", r, sendAsset, destAsset));
  if (quotes.length === 0) throw new NoPathError(sendAsset, destAsset, args.destAmount, "strict-receive");
  return quotes.reduce((best, q) => (toStroops(q.sendAmount) < toStroops(best.sendAmount) ? q : best));
}

/** The settlement asset: USDC from SETTLEMENT_USDC_ISSUER (read lazily). */
export async function settlementUsdc(): Promise<SettlementAsset> {
  return usdc((await import("../env")).env.SETTLEMENT_USDC_ISSUER);
}

export { InvalidAssetError };
