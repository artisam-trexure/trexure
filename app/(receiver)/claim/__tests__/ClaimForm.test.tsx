// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const { connectWallet } = vi.hoisted(() => ({ connectWallet: vi.fn() }));
vi.mock("@/lib/wallet/wallet-kit", () => ({
  connectWallet,
  WalletError: class WalletError extends Error {},
}));

import { ClaimForm } from "../ClaimForm";

// vitest globals:false disables Testing Library's automatic cleanup.
afterEach(cleanup);

const G = "GBPYEFD2VOGWR7HFLXDL7GF423KJ56VUFJT6HW5XWXPMMDKITBIGYCFW";

describe("ClaimForm prefill (#81)", () => {
  it("pre-fills the note textarea from initialNote (emailed-link flow)", () => {
    render(<ClaimForm csrfToken="x" initialNote="trexure-note-v1-abc" />);
    const ta = screen.getByPlaceholderText("trexure-note-v1-…") as HTMLTextAreaElement;
    expect(ta.value).toBe("trexure-note-v1-abc");
  });

  it("defaults to an empty note when none is provided (manual claim)", () => {
    render(<ClaimForm csrfToken="x" />);
    const ta = screen.getByPlaceholderText("trexure-note-v1-…") as HTMLTextAreaElement;
    expect(ta.value).toBe("");
  });
});

describe("ClaimForm link-only claim (#184)", () => {
  const NOTE = "trexure-note-v1-" + "a".repeat(192);

  afterEach(() => vi.unstubAllGlobals());

  /** Submit a valid wallet claim and return the body that reached the API. */
  async function submitWith(props: { claimToken?: string }) {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => ({ method: "wallet", txHash: "t", explorerUrl: "https://x" }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    render(<ClaimForm csrfToken="x" initialNote={NOTE} {...props} />);
    fireEvent.change(screen.getByPlaceholderText("G…"), { target: { value: G } });
    fireEvent.click(screen.getByText("Claim my payment"));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    return JSON.parse(fetchMock.mock.calls[0]![1].body as string) as Record<string, unknown>;
  }

  it("sends the link token so a recipient with no account can claim", async () => {
    expect(await submitWith({ claimToken: "tok_abc" })).toMatchObject({ claimToken: "tok_abc" });
  });

  it("omits it entirely for a signed-in receiver (session auth)", async () => {
    expect(await submitWith({})).not.toHaveProperty("claimToken");
  });
});

describe("ClaimForm wallet connect (#185)", () => {
  it("fills the Stellar address when a wallet connects", async () => {
    connectWallet.mockResolvedValue(G);
    render(<ClaimForm csrfToken="x" />); // wallet is the default method
    fireEvent.click(screen.getByText("Connect wallet"));
    await waitFor(() =>
      expect((screen.getByPlaceholderText("G…") as HTMLInputElement).value).toBe(G),
    );
  });
});
