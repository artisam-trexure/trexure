/**
 * Trexure API client (#198, part of #189).
 *
 * A tiny, dependency-free wrapper over Trexure's public API so other Stellar apps
 * can embed the reconciliation + receipt primitive. Uses the global `fetch`
 * (Node 18+/browsers); pass `opts.fetch` to inject a custom transport or a mock.
 *
 * Security: an API key is tenant-scoped — never ship it in a browser bundle.
 */

export interface TrexureClientOptions {
  /** A tenant API key, minted from the Trexure app's API-keys settings. */
  apiKey: string;
  /** API origin. Defaults to the hosted staging app. */
  baseUrl?: string;
  /** Injectable fetch (defaults to the global). Useful for tests/proxies. */
  fetch?: typeof fetch;
}

/** Thrown on a non-2xx API response; carries the HTTP status and problem detail. */
export class TrexureApiError extends Error {
  readonly status: number;
  readonly detail?: string;

  constructor(status: number, message: string, detail?: string) {
    super(message);
    this.name = "TrexureApiError";
    this.status = status;
    this.detail = detail;
  }
}

const DEFAULT_BASE_URL = "https://app.trexure.xyz";

export class TrexureClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly doFetch: typeof fetch;

  constructor(opts: TrexureClientOptions) {
    if (!opts?.apiKey) throw new Error("TrexureClient: `apiKey` is required");
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    const f = opts.fetch ?? globalThis.fetch;
    if (typeof f !== "function") {
      throw new Error("TrexureClient: no `fetch` available — pass `opts.fetch`");
    }
    this.doFetch = f;
  }

  /**
   * Fetch the reconciled, Stripe-style receipt for a payment. The shape varies
   * by rail (fiat off-ramp vs pool-wallet), so it is returned as `unknown` for
   * the caller to narrow. Throws {@link TrexureApiError} on a non-2xx response.
   */
  async getReceipt(paymentId: string): Promise<unknown> {
    if (!paymentId) throw new Error("getReceipt: `paymentId` is required");
    const url = `${this.baseUrl}/api/payments/${encodeURIComponent(paymentId)}/receipt`;
    const res = await this.doFetch(url, {
      headers: { authorization: `Bearer ${this.apiKey}` },
    });
    if (!res.ok) {
      throw new TrexureApiError(res.status, `Trexure API error (${res.status})`, await problemDetail(res));
    }
    return res.json();
  }
}

/** Best-effort extraction of a problem+json `detail` (or `title`) from an error body. */
async function problemDetail(res: Response): Promise<string | undefined> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object") {
      const b = body as Record<string, unknown>;
      if (typeof b.detail === "string") return b.detail;
      if (typeof b.title === "string") return b.title;
    }
  } catch {
    // non-JSON error body — nothing to extract
  }
  return undefined;
}
