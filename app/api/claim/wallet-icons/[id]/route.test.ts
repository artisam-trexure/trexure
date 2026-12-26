import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const get = (id: string) => GET(new Request("http://localhost/x"), { params: Promise.resolve({ id }) });
const stub = (body: BodyInit, type: string, status = 200) => {
  const f = vi.fn(async (_url: string) => new Response(body, { status, headers: { "content-type": type } }));
  vi.stubGlobal("fetch", f);
  return f;
};
afterEach(() => vi.unstubAllGlobals());

describe("GET /api/claim/wallet-icons/[id]", () => {
  it("serves a listed wallet's logo from its fixed URL", async () => {
    const f = stub("png", "image/png");
    const res = await get("lobstr");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(await res.text()).toBe("png");
    expect(f.mock.calls[0]![0]).toBe("https://stellar.creit.tech/wallet-icons/lobstr.png");
  });

  it("never fetches for an unknown id", async () => {
    const f = stub("png", "image/png");
    for (const id of ["nope", "https://evil.test/x.png", "__proto__", "../lobstr"]) {
      expect((await get(id)).status).toBe(404);
    }
    expect(f).not.toHaveBeenCalled();
  });

  it("answers 502 for anything but a reasonable PNG", async () => {
    stub("<svg/>", "image/svg+xml");
    expect((await get("lobstr")).status).toBe(502);
    stub("gone", "image/png", 404);
    expect((await get("lobstr")).status).toBe(502);
    stub("x".repeat(200_001), "image/png");
    expect((await get("lobstr")).status).toBe(502);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    expect((await get("lobstr")).status).toBe(502);
  });
});
