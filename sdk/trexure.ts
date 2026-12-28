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

/** Body for creating a payment — mirrors the API's `createPaymentSchema`. */
export interface CreatePaymentInput {
  /** Opaque label for the recipient (name, invoice id, …). */
  recipientRef: string;
  /** Positive decimal string with at most 7 decimal places, e.g. "1500.00". */
  amount: string;
  sourceAsset: "USDC" | "XLM";
  targetCurrency: string;
  anchorId: string;
  memo?: string;
}

/** The created payment (at least an id + status; other fields passed through). */
export interface CreatedPayment {
  id: string;
  status: string;
  [key: string]: unknown;
}

/** Filters for listing payments. */
export interface ListPaymentsQuery {
  status?: string;
  /** e.g. "USD->PHP". */
  corridor?: string;
  cursor?: string;
  /** Page size (1–100; the API defaults to 20 and clamps to 100). */
  limit?: number;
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
    return this.request("GET", `/api/payments/${encodeURIComponent(paymentId)}/receipt`);
  }

  /**
   * Create a payment. Pass `idempotencyKey` to safely retry — the API dedupes on
   * the `Idempotency-Key` header. Throws {@link TrexureApiError} on a non-2xx.
   */
  async createPayment(input: CreatePaymentInput, opts?: { idempotencyKey?: string }): Promise<CreatedPayment> {
    return (await this.request("POST", "/api/payments", {
      body: input,
      idempotencyKey: opts?.idempotencyKey,
    })) as CreatedPayment;
  }

  /** List the tenant's payments (paginated). Throws {@link TrexureApiError} on a non-2xx. */
  async listPayments(query?: ListPaymentsQuery): Promise<unknown> {
    return this.request("GET", "/api/payments", {
      query: query as Record<string, string | number | undefined> | undefined,
    });
  }

  private async request(
    method: string,
    path: string,
    opts?: { body?: unknown; idempotencyKey?: string; query?: Record<string, string | number | undefined> },
  ): Promise<unknown> {
    const qs = opts?.query
      ? new URLSearchParams(
          Object.entries(opts.query)
            .filter(([, v]) => v !== undefined && v !== "")
            .map(([k, v]) => [k, String(v)]),
        ).toString()
      : "";
    const headers: Record<string, string> = { authorization: `Bearer ${this.apiKey}` };
    if (opts?.body !== undefined) headers["content-type"] = "application/json";
    if (opts?.idempotencyKey) headers["idempotency-key"] = opts.idempotencyKey;

    const res = await this.doFetch(`${this.baseUrl}${path}${qs ? `?${qs}` : ""}`, {
      method,
      headers,
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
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
