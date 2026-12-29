import { describe, it, expect } from "vitest";
import { smallestLineGap, textLines } from "../../test/helpers/pdf-lines";
import { renderReceiptPdf } from "../../lib/pdf/receipt";

const RECEIPT = {
  id: "rcpt_demo",
  paymentId: "pay_demo",
  status: "settled",
  created: "2026-07-15T08:21:04Z",
  corridor: { from: "USD", to: "PHP" },
  amounts: {
    source: { currency: "USD", value: "2500.00" },
    destination: { currency: "PHP", value: "141750.00" },
  },
  fx: { rate: "56.70", asOf: "2026-07-15T08:20:55Z" },
  fees: { network: "0.00041 XLM", anchor: "PHP 50.00", platform: "0.00" },
  slippage: "0.0008",
  onchain: { txHash: "abc", ledger: 123456, proofHash: "def", asset: "USDC" },
  fiat: { provider: "mock-anchor", reference: "mock_x", bankRef: "PH-1" },
  privacy: { shielded: true, viewKeyDisclosed: false },
};

describe("renderReceiptPdf", () => {
  it("returns a non-empty PDF buffer starting with the %PDF header", async () => {
    const buf = await renderReceiptPdf(RECEIPT);
    expect(buf.length).toBeGreaterThan(500);
    expect(buf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });

  it("does not print a wrapped hash over the next line", async () => {
    const onchain = { ...RECEIPT.onchain, txHash: "e".repeat(64), proofHash: `0x${"d".repeat(64)}` };
    const buf = await renderReceiptPdf({ ...RECEIPT, onchain });
    expect(smallestLineGap(buf)).toBeGreaterThanOrEqual(11); // the font size
  });

  it("keeps the settlement, yield and privacy rows under their own headings (#324)", async () => {
    const settlement = { txHash: "a", explorerUrl: "https://stellar.expert/x", slippage: "0" };
    const order = async (extra: object) => {
      const lines = textLines(await renderReceiptPdf({ ...RECEIPT, ...extra }));
      return lines.filter((l) => ["Settlement on Stellar", "SETTLEMENT TX", "Treasury yield", "YIELD ASSET", "Privacy", "SHIELDED"].includes(l));
    };
    const y = { asset: "USDY" };
    expect(await order({ settlement, yield: y })).toEqual([
      "Settlement on Stellar", "SETTLEMENT TX", "Treasury yield", "YIELD ASSET", "Privacy", "SHIELDED",
    ]);
    expect(await order({ settlement })).toEqual(["Settlement on Stellar", "SETTLEMENT TX", "Privacy", "SHIELDED"]);
    expect(await order({ yield: y })).toEqual(["YIELD ASSET", "SHIELDED"]);
  });

  it("shows a settlement with its full hash as a link, without overlapping lines (#324)", async () => {
    const txHash = "a1b2c3d4".repeat(8);
    const settlement = {
      txHash, ledger: 6500000, explorerUrl: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
      sendAsset: "XLM", receiveAsset: "USDC", amountSent: "1200.0000000", amountExpected: "2500.0000000",
      minReceived: "2475.0000000", amountReceived: "2487.5000000", rate: "2.0729166", slippage: "0.0050000",
    };
    const onchain = { ...RECEIPT.onchain, txHash: "e".repeat(64), proofHash: `0x${"d".repeat(64)}` };
    const buf = await renderReceiptPdf({ ...RECEIPT, onchain, settlement });
    expect(smallestLineGap(buf)).toBeGreaterThanOrEqual(11);
    expect(buf.toString("latin1")).toContain(settlement.explorerUrl); // the link annotation
    const plain = (await renderReceiptPdf({ ...RECEIPT, onchain })).toString("latin1");
    expect(plain).not.toContain("stellar.expert");
  });

  it("does not embed any view-key material", async () => {
    const buf = await renderReceiptPdf(RECEIPT);
    const text = buf.toString("latin1");
    expect(text.toLowerCase()).not.toContain("viewkey");
  });
});
