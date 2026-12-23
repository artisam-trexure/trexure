/**
 * Multi-wallet connect via Stellar Wallets Kit (#185) — Freighter, LOBSTR, xBull,
 * Albedo, and other SEP-43 wallets behind one picker.
 *
 * Client-only: the kit is dynamically imported so it never evaluates during SSR
 * (it touches `window` and pulls a browser wallet / WalletConnect stack). No
 * private key ever reaches our servers — wallets sign client-side; here we only
 * read the connected public address.
 */
import { withLocalIcons } from "./wallet-icons";

/** A user-facing error from the connect flow (cancelled / no wallet / load failure). */
export class WalletError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WalletError";
  }
}

let initialized = false;

function errorMessage(e: unknown): string | undefined {
  if (e && typeof e === "object" && "message" in e) {
    const m = (e as { message: unknown }).message;
    if (typeof m === "string" && m.trim()) return m;
  }
  return undefined;
}

/**
 * Open the wallet picker and return the connected `G…` address. Throws
 * {@link WalletError} when the kit can't load or the user cancels.
 */
export async function connectWallet(): Promise<string> {
  if (typeof window === "undefined") {
    throw new WalletError("Wallet connect is only available in the browser.");
  }

  let StellarWalletsKit: typeof import("@creit.tech/stellar-wallets-kit").StellarWalletsKit;
  let Networks: typeof import("@creit.tech/stellar-wallets-kit").Networks;
  let defaultModules: typeof import("@creit.tech/stellar-wallets-kit/modules/utils").defaultModules;
  try {
    // `defaultModules`/module IDs live in subpath exports, not the root.
    [{ StellarWalletsKit, Networks }, { defaultModules }] = await Promise.all([
      import("@creit.tech/stellar-wallets-kit"),
      import("@creit.tech/stellar-wallets-kit/modules/utils"),
    ]);
  } catch {
    throw new WalletError("Could not load the wallet connector.");
  }

  if (!initialized) {
    StellarWalletsKit.init({ network: Networks.TESTNET, modules: withLocalIcons(defaultModules()) });
    initialized = true;
  }

  try {
    const { address } = await StellarWalletsKit.authModal();
    if (!address) throw new WalletError("The wallet did not return an address.");
    return address;
  } catch (e) {
    if (e instanceof WalletError) throw e;
    throw new WalletError(errorMessage(e) ?? "Wallet connection was cancelled.");
  }
}
