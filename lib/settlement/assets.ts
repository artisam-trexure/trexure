/**
 * Stellar asset helpers for the settlement leg (#286).
 *
 * Pure module (no `server-only`, no env): parse the `native` / `CODE:ISSUER`
 * notation used across settlement config and quotes, and render an asset as the
 * query parameters Horizon's path endpoints expect.
 */
import { StrKey } from "@stellar/stellar-sdk";
import { AppError } from "../http/problem";

export type SettlementAsset =
  | { type: "native" }
  | { type: "credit_alphanum4" | "credit_alphanum12"; code: string; issuer: string };

export class InvalidAssetError extends AppError {
  constructor(input: string, reason: string) {
    super(422, "Invalid asset", `"${input}" is not a valid Stellar asset: ${reason}. Use "native" or "CODE:ISSUER".`);
    this.name = "InvalidAssetError";
  }
}

const ASSET_CODE = /^[A-Za-z0-9]{1,12}$/;

/** Parse `native` (or `XLM`) or `CODE:ISSUER`. Throws InvalidAssetError. */
export function parseAsset(input: string): SettlementAsset {
  const s = input.trim();
  if (s === "native" || s === "XLM") return { type: "native" };

  const parts = s.split(":");
  if (parts.length !== 2) throw new InvalidAssetError(input, "expected exactly one ':' between code and issuer");
  const [code, issuer] = parts as [string, string];
  if (!ASSET_CODE.test(code)) throw new InvalidAssetError(input, "the code must be 1–12 letters or digits");
  if (!StrKey.isValidEd25519PublicKey(issuer)) throw new InvalidAssetError(input, "the issuer is not a valid G… account");
  return { type: code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12", code, issuer };
}

/** `native` or `CODE:ISSUER` — the canonical string form (Horizon's list notation). */
export function assetToString(a: SettlementAsset): string {
  return a.type === "native" ? "native" : `${a.code}:${a.issuer}`;
}

/** An asset for people: `XLM` or its code, without the issuer. */
export const assetLabel = (a: SettlementAsset): string => (a.type === "native" ? "XLM" : a.code);

/** An amount for people: at least 2 decimal places, no other trailing zeros ("99.0000000" → "99.00"). */
export function plainAmount(amount: string): string {
  const [whole, frac = ""] = amount.split(".");
  return `${whole}.${frac.replace(/0+$/, "").padEnd(2, "0")}`;
}

/** USDC issued by `issuer` (the settlement asset; issuer from SETTLEMENT_USDC_ISSUER). */
export function usdc(issuer: string): SettlementAsset {
  return parseAsset(`USDC:${issuer}`);
}

/** Horizon's `<prefix>_asset_type` / `_code` / `_issuer` query parameters for one asset. */
export function assetQueryParams(prefix: string, a: SettlementAsset): Record<string, string> {
  if (a.type === "native") return { [`${prefix}_asset_type`]: "native" };
  return {
    [`${prefix}_asset_type`]: a.type,
    [`${prefix}_asset_code`]: a.code,
    [`${prefix}_asset_issuer`]: a.issuer,
  };
}

/** Rebuild an asset from Horizon's `<prefix>_asset_*` record fields (or a path entry). */
export function assetFromHorizon(rec: Record<string, unknown>, prefix?: string): SettlementAsset {
  const k = (f: string) => (prefix ? `${prefix}_asset_${f}` : `asset_${f}`);
  const type = rec[k("type")];
  if (type === "native") return { type: "native" };
  if (type === "credit_alphanum4" || type === "credit_alphanum12") {
    return { type, code: String(rec[k("code")]), issuer: String(rec[k("issuer")]) };
  }
  throw new Error(`Unexpected Horizon asset type: ${String(type)}`);
}
