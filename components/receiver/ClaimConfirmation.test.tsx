// @vitest-environment jsdom
import { afterEach, describe, it, expect } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

import { ClaimConfirmation, type ClaimResult } from "./ClaimConfirmation";

afterEach(cleanup);

const bankResult: ClaimResult = {
  method: "bank",
  txHash: "abc123",
  explorerUrl: "https://stellar.expert/explorer/testnet/tx/abc123",
  paymentId: "pay_1",
  receipt: { amounts: { destination: { currency: "PHP", value: "1250.00" } } },
};

const walletResult: ClaimResult = {
  method: "wallet",
  txHash: "def456",
  explorerUrl: "https://stellar.expert/explorer/testnet/tx/def456",
  paymentId: "pay_2",
  receipt: { amounts: { destination: { currency: "XLM", value: "120.0000000" } } },
};

describe("ClaimConfirmation (#190)", () => {
  it("ends the bank cash-out on '₱{amount} received'", () => {
    render(<ClaimConfirmation result={bankResult} />);
    expect(screen.getByText("₱1250.00 received")).toBeTruthy();
    // One status only, and never presented as a real bank transfer.
    expect(screen.getByText("Paid")).toBeTruthy();
    expect(screen.queryByText(/settling/i)).toBeNull();
    expect(screen.getByText(/bank payout is simulated/i)).toBeTruthy();
  });

  it("confirms a wallet payout landed in the recipient's wallet", () => {
    render(<ClaimConfirmation result={walletResult} />);
    expect(screen.getByText("120.0000000 XLM sent to your wallet")).toBeTruthy();
    expect(screen.getByText("The funds are in your Stellar wallet now.")).toBeTruthy();
    expect(screen.queryByText(/simulated/i)).toBeNull();
  });

  it("falls back gracefully when no destination amount is present", () => {
    render(<ClaimConfirmation result={{ ...bankResult, receipt: undefined }} />);
    expect(screen.getByText("Payment received")).toBeTruthy();
  });

  it("keeps the explorer link as secondary proof", () => {
    render(<ClaimConfirmation result={bankResult} />);
    const link = screen.getByText("View transaction").closest("a");
    expect(link?.getAttribute("href")).toBe(bankResult.explorerUrl);
  });
});
