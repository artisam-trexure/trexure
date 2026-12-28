import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { usdc } from "./assets";
import {
  AccountLookupError,
  assertCanReceive,
  DestinationAccountMissingError,
  NoTrustlineError,
  TrustlineLimitError,
  TrustlineNotAuthorizedError,
} from "./trustline";

const USDC = usdc("GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
const ISSUER = (USDC as { issuer: string }).issuer;
const ACCOUNT = Keypair.random().publicKey();

const native = { asset_type: "native", balance: "10000.0000000" };
const line = (over: Record<string, unknown> = {}) => ({
  asset_type: "credit_alphanum4",
  asset_code: "USDC",
  asset_issuer: ISSUER,
  balance: "0.0000000",
  limit: "922337203685.4775807",
  buying_liabilities: "0.0000000",
  is_authorized: true,
  ...over,
});
const horizon = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
const check = (fetchImpl: typeof fetch, amount = "100", account = ACCOUNT, asset = USDC) =>
  assertCanReceive(account, asset, amount, { horizonUrl: "https://horizon.test/", fetchImpl });

describe("assertCanReceive", () => {
  it("passes for an authorized trustline with room", async () => {
    const fetchImpl = horizon(200, { balances: [line(), native] });
    await expect(check(fetchImpl)).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledWith(`https://horizon.test/accounts/${ACCOUNT}`, expect.anything());
  });

  it("refuses an account that does not exist", async () => {
    await expect(check(horizon(404, {}))).rejects.toBeInstanceOf(DestinationAccountMissingError);
  });

  it("refuses an account without a trustline", async () => {
    await expect(check(horizon(200, { balances: [native] }))).rejects.toBeInstanceOf(NoTrustlineError);
  });

  it("does not count USDC from another issuer", async () => {
    const other = line({ asset_issuer: Keypair.random().publicKey(), balance: "500.0000000" });
    await expect(check(horizon(200, { balances: [other, native] }))).rejects.toBeInstanceOf(NoTrustlineError);
  });

  it("refuses a trustline the issuer has not authorized", async () => {
    const frozen = line({ is_authorized: false, is_authorized_to_maintain_liabilities: true });
    await expect(check(horizon(200, { balances: [frozen] }))).rejects.toBeInstanceOf(TrustlineNotAuthorizedError);
  });

  it("refuses when the limit has too little room, counting open offers", async () => {
    const full = line({ limit: "150.0000000", balance: "40.0000000", buying_liabilities: "10.0000001" });
    const refused = check(horizon(200, { balances: [full] }));
    await expect(refused).rejects.toBeInstanceOf(TrustlineLimitError);
    await expect(refused).rejects.toThrow(/only 99\.9999999 more/);
    const exact = line({ limit: "150.0000000", balance: "50.0000000" });
    await expect(check(horizon(200, { balances: [exact] }))).resolves.toBeUndefined();
  });

  it("needs no trustline for XLM, or for an issuer receiving its own asset", async () => {
    const fetchImpl = horizon(200, { balances: [native] });
    await expect(check(fetchImpl, "1", ACCOUNT, { type: "native" })).resolves.toBeUndefined();
    await expect(check(fetchImpl, "1", ISSUER)).resolves.toBeUndefined();
  });

  it("reports an unreadable account as a failed check, not as a missing trustline", async () => {
    const down = vi.fn(async () => { throw new Error("ECONNRESET"); }) as unknown as typeof fetch;
    await expect(check(down)).rejects.toBeInstanceOf(AccountLookupError);
    await expect(check(horizon(503, {}))).rejects.toBeInstanceOf(AccountLookupError);
    await expect(check(horizon(200, {}))).rejects.toBeInstanceOf(AccountLookupError);
  });

  it("refuses more than 7 decimals before asking Horizon", async () => {
    const fetchImpl = horizon(200, { balances: [line()] });
    await expect(check(fetchImpl, "1.00000001")).rejects.toMatchObject({ status: 422 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
