// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ init: vi.fn(), authModal: vi.fn(), defaultModules: vi.fn() }));
vi.mock("@creit.tech/stellar-wallets-kit", () => ({
  StellarWalletsKit: { init: h.init, authModal: h.authModal },
  Networks: { TESTNET: "Test SDF Network ; September 2015", PUBLIC: "Public Global Stellar Network ; September 2015" },
}));
vi.mock("@creit.tech/stellar-wallets-kit/modules/utils", () => ({ defaultModules: h.defaultModules }));

import { connectWallet, WalletError } from "./wallet-kit";

const G = "GBPYEFD2VOGWR7HFLXDL7GF423KJ56VUFJT6HW5XWXPMMDKITBIGYCFW";

beforeEach(() => {
  h.init.mockReset();
  h.authModal.mockReset();
  h.defaultModules.mockReset().mockReturnValue([
    { productId: "lobstr", productIcon: "https://stellar.creit.tech/wallet-icons/lobstr.png" },
    { productId: "dcent", productIcon: "data:image/png;base64,AA" },
  ]);
});

describe("connectWallet (#185)", () => {
  // First test: the module-level init runs here (once), so assert its config too.
  it("initializes the kit for testnet, opens the picker, and returns the address", async () => {
    h.authModal.mockResolvedValue({ address: G });
    expect(await connectWallet()).toBe(G);
    expect(h.init).toHaveBeenCalledWith(expect.objectContaining({ network: "Test SDF Network ; September 2015" }));
    // Logos come from our own origin (the CSP blocks others); inline ones are kept.
    expect(h.init.mock.calls[0]![0].modules).toEqual([
      { productId: "lobstr", productIcon: "/api/claim/wallet-icons/lobstr" },
      { productId: "dcent", productIcon: "data:image/png;base64,AA" },
    ]);
    expect(h.authModal).toHaveBeenCalledOnce();
  });

  it("throws a WalletError when the user cancels the modal", async () => {
    h.authModal.mockRejectedValue(new Error("Modal closed by the user"));
    await expect(connectWallet()).rejects.toBeInstanceOf(WalletError);
    await expect(connectWallet()).rejects.toThrow(/Modal closed by the user/);
  });

  it("throws a WalletError when the wallet returns no address", async () => {
    h.authModal.mockResolvedValue({ address: "" });
    await expect(connectWallet()).rejects.toThrow(/did not return an address/);
  });
});
