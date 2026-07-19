/**
 * Thin, client-only wrapper over `@stellar/freighter-api` (#194, part of #185).
 *
 * The SDK is dynamically imported inside each call so the module never evaluates
 * during SSR (it touches `window`). No private keys ever reach our servers —
 * Freighter signs client-side; here we only read the connected public key.
 */

/** A user-facing error from the connect flow (not installed / rejected / etc.). */
export class FreighterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FreighterError";
  }
}

function errorMessage(e: unknown): string | undefined {
  if (e && typeof e === "object" && "message" in e) {
    const m = (e as { message: unknown }).message;
    if (typeof m === "string" && m.trim()) return m;
  }
  return undefined;
}

/** Whether the Freighter browser extension is available. Never throws. */
export async function isFreighterAvailable(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  try {
    const { isConnected } = await import("@stellar/freighter-api");
    const res = await isConnected();
    return Boolean(res.isConnected) && !res.error;
  } catch {
    return false;
  }
}

/**
 * Prompt the user to connect Freighter and return the connected `G…` address.
 * Throws {@link FreighterError} with a friendly message when the extension is
 * unavailable or the user rejects the request.
 */
export async function connectFreighter(): Promise<string> {
  if (typeof window === "undefined") {
    throw new FreighterError("Freighter is only available in the browser.");
  }

  let api: typeof import("@stellar/freighter-api");
  try {
    api = await import("@stellar/freighter-api");
  } catch {
    throw new FreighterError("Could not load Freighter.");
  }

  const available = await api
    .isConnected()
    .then((r) => Boolean(r.isConnected) && !r.error)
    .catch(() => false);
  if (!available) {
    throw new FreighterError("Freighter isn’t installed. Install it, or paste your address instead.");
  }

  const res = await api.requestAccess();
  if (res.error) {
    throw new FreighterError(errorMessage(res.error) ?? "Freighter connection was rejected.");
  }
  if (!res.address) {
    throw new FreighterError("Freighter did not return an address.");
  }
  return res.address;
}
