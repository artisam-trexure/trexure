/** Horizon access shared by the settlement modules. Pure: no env, no `server-only`. */

const REQUEST_TIMEOUT_MS = 30_000;

export type HorizonBody = Record<string, unknown> & { extras?: { result_xdr?: string } };
export type HorizonReply = { status: number; body: HorizonBody | null };

/** Status and JSON body, or null when Horizon could not be reached or read. */
export async function horizonRequest(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit = {},
): Promise<HorizonReply | null> {
  try {
    const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const text = await res.text();
    let body: HorizonBody | null = null;
    try {
      body = JSON.parse(text) as HorizonBody;
    } catch {
      // A proxy error page: the status alone decides.
    }
    return { status: res.status, body };
  } catch {
    return null;
  }
}

/** Horizon's decimal string → stroops; unlike `toStroops`, zero is fine. */
export const balanceStroops = (v: unknown): bigint => BigInt(String(v ?? "0.0000000").replace(".", ""));
