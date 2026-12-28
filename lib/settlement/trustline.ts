/**
 * Can an account receive an asset? (#321)
 *
 * The network refuses a payment to an account that is missing, does not trust
 * the asset, is not authorized to hold it, or is at its limit. Checked before
 * anything is sent, so each case gets its own clear error. An asset is its code
 * AND its issuer: "USDC" from someone else does not count.
 */
import { AppError } from "../http/problem";
import { assetToString, type SettlementAsset } from "./assets";
import { balanceStroops, horizonRequest } from "./horizon";
import { fromStroops, toStroops } from "./path-payment";

export type TrustlineOptions = {
  /** Horizon base URL; defaults to env.STELLAR_HORIZON_URL. */
  horizonUrl?: string;
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
};

export class DestinationAccountMissingError extends AppError {
  constructor(account: string) {
    super(422, "Receiving account not found", `${account} does not exist on the Stellar network, so nothing was sent.`);
    this.name = "DestinationAccountMissingError";
  }
}

export class NoTrustlineError extends AppError {
  constructor(account: string, asset: SettlementAsset) {
    super(422, "No trustline", `${account} has no trustline for ${assetToString(asset)}, so nothing was sent.`);
    this.name = "NoTrustlineError";
  }
}

export class TrustlineNotAuthorizedError extends AppError {
  constructor(account: string, asset: SettlementAsset) {
    super(
      422,
      "Trustline not authorized",
      `The issuer has not authorized ${account} to hold ${assetToString(asset)}, so nothing was sent.`,
    );
    this.name = "TrustlineNotAuthorizedError";
  }
}

export class TrustlineLimitError extends AppError {
  constructor(account: string, asset: SettlementAsset, room: string) {
    super(
      422,
      "Trustline limit too low",
      `${account} can receive only ${room} more ${assetToString(asset)}, so nothing was sent.`,
    );
    this.name = "TrustlineLimitError";
  }
}

/** The account could not be read, which says nothing about its trustline. */
export class AccountLookupError extends AppError {
  constructor(reason: string) {
    super(502, "Account check failed", `The receiving account could not be checked: ${reason}. Nothing was sent.`);
    this.name = "AccountLookupError";
  }
}

export async function assertCanReceive(
  account: string,
  asset: SettlementAsset,
  amount: string,
  opts: TrustlineOptions = {},
): Promise<void> {
  const wanted = toStroops(amount);
  const base = (opts.horizonUrl ?? (await import("../env")).env.STELLAR_HORIZON_URL).replace(/\/$/, "");
  const reply = await horizonRequest(opts.fetchImpl ?? fetch, `${base}/accounts/${account}`);
  if (reply === null) throw new AccountLookupError("could not reach Horizon");
  if (reply.status === 404) throw new DestinationAccountMissingError(account);
  const balances = reply.body?.balances;
  if (reply.status !== 200 || !Array.isArray(balances)) {
    throw new AccountLookupError(`Horizon answered ${reply.status}`);
  }

  // Every account can receive XLM, and an issuer its own asset, without a trustline.
  if (asset.type === "native" || asset.issuer === account) return;

  const line = (balances as Array<Record<string, unknown>>).find(
    (l) => l.asset_code === asset.code && l.asset_issuer === asset.issuer,
  );
  if (!line) throw new NoTrustlineError(account, asset);
  if (line.is_authorized !== true) throw new TrustlineNotAuthorizedError(account, asset);
  // Open buy offers have already claimed part of the limit.
  const room = balanceStroops(line.limit) - balanceStroops(line.balance) - balanceStroops(line.buying_liabilities);
  if (room < wanted) throw new TrustlineLimitError(account, asset, fromStroops(room > 0n ? room : 0n));
}
