// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const { connectFreighter } = vi.hoisted(() => ({ connectFreighter: vi.fn() }));
vi.mock("@/lib/wallet/freighter", () => ({
  connectFreighter,
  FreighterError: class FreighterError extends Error {},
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

describe("ClaimForm Freighter connect (#194)", () => {
  it("fills the Stellar address when Freighter connects", async () => {
    connectFreighter.mockResolvedValue(G);
    render(<ClaimForm csrfToken="x" />); // wallet is the default method
    fireEvent.click(screen.getByText("Connect Freighter"));
    await waitFor(() =>
      expect((screen.getByPlaceholderText("G…") as HTMLInputElement).value).toBe(G),
    );
  });
});
