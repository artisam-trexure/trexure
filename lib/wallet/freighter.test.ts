// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the SDK the wrapper dynamically imports.
const { isConnected, requestAccess } = vi.hoisted(() => ({
  isConnected: vi.fn(),
  requestAccess: vi.fn(),
}));
vi.mock("@stellar/freighter-api", () => ({ isConnected, requestAccess }));

import { connectFreighter, isFreighterAvailable, FreighterError } from "./freighter";

beforeEach(() => {
  isConnected.mockReset();
  requestAccess.mockReset();
});

const G = "GBPYEFD2VOGWR7HFLXDL7GF423KJ56VUFJT6HW5XWXPMMDKITBIGYCFW";

describe("isFreighterAvailable", () => {
  it("is true when the extension reports connected", async () => {
    isConnected.mockResolvedValue({ isConnected: true });
    expect(await isFreighterAvailable()).toBe(true);
  });

  it("is false when not connected, on error, or when the SDK throws", async () => {
    isConnected.mockResolvedValue({ isConnected: false });
    expect(await isFreighterAvailable()).toBe(false);
    isConnected.mockResolvedValue({ isConnected: true, error: { message: "x" } });
    expect(await isFreighterAvailable()).toBe(false);
    isConnected.mockRejectedValue(new Error("boom"));
    expect(await isFreighterAvailable()).toBe(false);
  });
});

describe("connectFreighter", () => {
  it("returns the connected address on success", async () => {
    isConnected.mockResolvedValue({ isConnected: true });
    requestAccess.mockResolvedValue({ address: G });
    expect(await connectFreighter()).toBe(G);
  });

  it("throws a friendly error when the extension is unavailable", async () => {
    isConnected.mockResolvedValue({ isConnected: false });
    await expect(connectFreighter()).rejects.toBeInstanceOf(FreighterError);
    await expect(connectFreighter()).rejects.toThrow(/isn’t installed/);
    expect(requestAccess).not.toHaveBeenCalled();
  });

  it("surfaces a rejected request as a FreighterError", async () => {
    isConnected.mockResolvedValue({ isConnected: true });
    requestAccess.mockResolvedValue({ address: "", error: { message: "User declined access" } });
    await expect(connectFreighter()).rejects.toThrow(/User declined access/);
  });

  it("throws when no address comes back", async () => {
    isConnected.mockResolvedValue({ isConnected: true });
    requestAccess.mockResolvedValue({ address: "" });
    await expect(connectFreighter()).rejects.toThrow(/did not return an address/);
  });
});
