import { beforeEach, describe, expect, it, vi } from "vitest";

const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const ACCOUNT = "GAVWORJ3MNW6W6CQ7MDQMPWZCVSXVPSC7ANWK4SB6VVA3H3L5FSHCPCU";

const h = vi.hoisted(() => ({ canReceive: vi.fn(), quote: vi.fn(), send: vi.fn(), env: {} as Record<string, unknown> }));
vi.mock("../env", () => ({ env: h.env }));
vi.mock("../log", () => ({ logger: { info: vi.fn() } }));
vi.mock("./trustline", () => ({ assertCanReceive: h.canReceive }));
vi.mock("./path-payment", async (original) => ({
  ...(await original<typeof import("./path-payment")>()),
  quoteStrictReceive: h.quote,
}));
vi.mock("./path-payment-send", () => ({ sendPathPaymentStrictSend: h.send }));

import { settleInUsdc } from "./settle";

const usdc = { type: "credit_alphanum4", code: "USDC", issuer: ISSUER };
const hop = { type: "credit_alphanum4", code: "EURC", issuer: ISSUER };

beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(h.env, { SETTLEMENT_ACCOUNT: ACCOUNT, SETTLEMENT_USDC_ISSUER: ISSUER, SETTLEMENT_MAX_SLIPPAGE_BPS: 100 });
  h.quote.mockResolvedValue({
    mode: "strict-receive", sendAsset: { type: "native" }, destAsset: usdc,
    sendAmount: "46.3812340", destAmount: "100.0000000", path: [hop], rate: "2.1560000",
  });
  h.send.mockResolvedValue({ txHash: "swap1", ledger: 9, sentAmount: "46.3812340", receivedAmount: "99.5000000" });
});

describe("settleInUsdc", () => {
  it("sends the quoted XLM with the policy's minimum and returns what the network did", async () => {
    await expect(settleInUsdc("100")).resolves.toEqual({
      status: "CONFIRMED",
      sendAsset: "native",
      receiveAsset: `USDC:${ISSUER}`,
      amountSent: "46.3812340",
      amountExpected: "100.0000000",
      minReceived: "99.0000000",
      amountReceived: "99.5000000",
      maxSlippageBps: 100,
      path: [`EURC:${ISSUER}`],
      txHash: "swap1",
      ledger: 9,
    });
    expect(h.canReceive).toHaveBeenCalledWith(ACCOUNT, usdc, "100");
    expect(h.quote).toHaveBeenCalledWith({ sendAsset: "native", destAsset: usdc, destAmount: "100" });
    expect(h.send).toHaveBeenCalledExactlyOnceWith({
      sendAsset: { type: "native" }, sendAmount: "46.3812340", destination: ACCOUNT,
      destAsset: usdc, destMin: "99.0000000", path: [hop],
    });
  });

  it("sends nothing when the account cannot receive USDC", async () => {
    h.canReceive.mockRejectedValue(new Error("no trustline"));
    await expect(settleInUsdc("100")).rejects.toThrow("no trustline");
    expect(h.quote).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("sends nothing without a quote", async () => {
    h.quote.mockRejectedValue(new Error("no path"));
    await expect(settleInUsdc("100")).rejects.toThrow("no path");
    expect(h.send).not.toHaveBeenCalled();
  });
});
