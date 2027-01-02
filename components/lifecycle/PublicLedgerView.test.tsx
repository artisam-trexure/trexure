// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { PublicLedgerView } from "./PublicLedgerView";

afterEach(cleanup);

it("says the amount is public, and does not list it among the hidden details", () => {
  render(<PublicLedgerView proofHash="0xproof" amount="25.00 USDC" />);
  expect(screen.getByText("25.00 USDC")).toBeTruthy();
  expect(screen.queryByText(/no amount/i)).toBeNull();
  expect(screen.getByText(/settles in USDC, that exchange and its amounts are public too/)).toBeTruthy();
  const hidden = screen.getByText("Restricted — Shielded").closest("div")!.parentElement!;
  expect(hidden.textContent).toContain("Recipient");
  expect(hidden.textContent).not.toContain("Amount");
});
