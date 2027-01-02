// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";

import { ReceiptPanel } from "@/components/ReceiptPanel";

afterEach(cleanup);

const fiatReceipt = {
  id: "rcpt_1",
  paymentId: "p1",
  status: "settled" as const,
  created: "2026-07-08T00:00:00Z",
  corridor: { from: "USD", to: "PHP" },
  amounts: { source: { currency: "USD", value: "2500.00" }, destination: { currency: "PHP", value: "141750.00" } },
  fx: { rate: "56.70", asOf: "now" },
  fees: { network: "0.00041 XLM", anchor: "PHP 50.00", platform: "0.00" },
  slippage: "0.0000",
  onchain: { txHash: "fiattx", ledger: 1, proofHash: "0xproof", asset: "USDC" },
  fiat: { provider: "mock-anchor", reference: "ref1", bankRef: "PH-BANK-1" },
  privacy: { shielded: true, viewKeyDisclosed: false },
};

// On-chain-only pool wallet receipt — no fx/fees/slippage/fiat blocks.
const poolWalletReceipt = {
  id: "rcpt_2",
  paymentId: "p2",
  status: "settled" as const,
  rail: "pool-wallet",
  created: "2026-07-08T00:00:00Z",
  corridor: { from: "XLM", to: "XLM" },
  amounts: { source: { currency: "XLM", value: "10.0000000" }, destination: { currency: "XLM", value: "10.0000000" } },
  onchain: { txHash: "pooltx", ledger: 2, nullifierHash: "0xnull", asset: "XLM" },
  privacy: { shielded: true, viewKeyDisclosed: false },
};

const settlement = {
  txHash: "a".repeat(64), ledger: 6500000, explorerUrl: `https://stellar.expert/explorer/testnet/tx/${"a".repeat(64)}`,
  sendAsset: "XLM", receiveAsset: "USDC", amountSent: "1200.0000000", amountExpected: "2500.0000000",
  minReceived: "2475.0000000", amountReceived: "2487.5000000", rate: "2.0729166", slippage: "0.0050000",
};

describe("ReceiptPanel", () => {
  it("shows the settlement apart from the commitment record, with a link to the explorer (#324)", () => {
    render(<ReceiptPanel receipt={{ ...fiatReceipt, settlement }} />);
    const section = within(screen.getByRole("region", { name: "Settlement on Stellar" }));
    expect(section.getByRole("link").getAttribute("href")).toBe(settlement.explorerUrl);
    expect(section.getByRole("link").textContent).toBe(settlement.txHash);
    for (const text of ["1200.0000000 XLM", "2475.0000000 USDC", "2487.5000000 USDC", "1 XLM = 2.0729166 USDC", "0.50%"]) {
      expect(section.getByText(text)).toBeTruthy();
    }
    expect(section.queryByText("fiattx")).toBeNull();
    expect(screen.getByText("Commitment record")).toBeTruthy();
    expect(screen.getByText("fiattx")).toBeTruthy();
  });

  it("without a settlement: no settlement section, and the usual rows", () => {
    render(<ReceiptPanel receipt={fiatReceipt} />);
    expect(screen.queryByText("Settlement on Stellar")).toBeNull();
    expect(screen.getByText("Transaction ID")).toBeTruthy();
    expect(screen.getByText("Slippage")).toBeTruthy();
    expect(screen.getByText("PHP 50.00")).toBeTruthy();
  });

  it("says when the payout and its rate are simulated, and only then", () => {
    const { rerender } = render(<ReceiptPanel receipt={fiatReceipt} />);
    expect(screen.getByText(/Simulated bank payout/)).toBeTruthy();
    expect(screen.getByText("56.70 (demo)")).toBeTruthy();
    rerender(<ReceiptPanel receipt={{ ...fiatReceipt, fiat: { ...fiatReceipt.fiat, provider: "pdax" } }} />);
    expect(screen.queryByText(/Simulated/)).toBeNull();
    expect(screen.getByText("56.70")).toBeTruthy();
  });

  it("renders a full fiat receipt with fx/fees/bank ref", () => {
    render(<ReceiptPanel receipt={fiatReceipt} />);
    expect(screen.getByText("FX Rate")).toBeTruthy();
    expect(screen.getByText("Anchor Fee")).toBeTruthy();
    expect(screen.getByText("PH-BANK-1")).toBeTruthy();
  });

  it("offers Export PDF only where it does something", () => {
    const { rerender } = render(<ReceiptPanel receipt={fiatReceipt} />);
    expect(screen.queryByText("Export PDF")).toBeNull();
    const onExport = vi.fn();
    rerender(<ReceiptPanel receipt={fiatReceipt} onExport={onExport} />);
    screen.getByText("Export PDF").click();
    expect(onExport).toHaveBeenCalledOnce();
  });

  it("renders an on-chain-only pool receipt WITHOUT crashing (no fx/fees/fiat)", () => {
    // Regression: previously threw "Cannot read properties of undefined (reading 'rate')".
    render(<ReceiptPanel receipt={poolWalletReceipt} />);
    expect(screen.getByText("pooltx")).toBeTruthy(); // tx id still shown
    expect(screen.getByText("Nullifier")).toBeTruthy(); // shown in place of bank ref
    expect(screen.queryByText("FX Rate")).toBeNull();
    expect(screen.queryByText("Anchor Fee")).toBeNull();
    expect(screen.queryByText("Bank Reference")).toBeNull();
  });
});
