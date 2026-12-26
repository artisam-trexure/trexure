import { problem } from "@/lib/http/problem";
import { WALLET_ICONS } from "@/lib/wallet/wallet-icons";

const MAX_BYTES = 200_000;
const DAY = 86_400;

/**
 * A wallet logo for the claim page's picker. Public: emailed claim links have
 * no session. The URL comes from a fixed list, never from the request, and only
 * PNG is passed on (an SVG could carry script).
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const url = WALLET_ICONS.get((await params).id);
  if (!url) return problem(404, "Not Found");
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5_000), next: { revalidate: DAY } });
    if (!res.ok || !res.headers.get("content-type")?.startsWith("image/png")) throw new Error("not a PNG");
    const body = await res.arrayBuffer();
    if (body.byteLength > MAX_BYTES) throw new Error("too large");
    return new Response(body, {
      headers: { "content-type": "image/png", "cache-control": `public, max-age=${DAY}` },
    });
  } catch {
    return problem(502, "Wallet logo unavailable");
  }
}
