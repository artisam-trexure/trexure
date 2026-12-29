// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ path: "/payments", start: vi.fn(async () => {}), stop: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => h.path, useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("./recorder", () => ({ startRecording: h.start, stopRecording: h.stop }));

import { ReplayChoice } from "./ReplayChoice";
import { SessionReplay } from "./SessionReplay";

const props = { token: "phc_x", userId: "u1" };
let written: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  h.path = "/payments";
  written = [];
  vi.spyOn(document, "cookie", "set").mockImplementation((v) => void written.push(v));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("SessionReplay", () => {
  it("records nothing until Accept", () => {
    render(<SessionReplay {...props} initialConsent={null} />);
    expect(h.start).not.toHaveBeenCalled();
    screen.getByRole("button", { name: "Accept" }).click();
    return vi.waitFor(() => {
      expect(h.start).toHaveBeenCalledExactlyOnceWith("phc_x");
      expect(written[0]).toMatch(/^trexure_replay_consent=accepted\.u1;.*Secure/);
      expect(screen.queryByRole("region", { name: "Session recording" })).toBeNull();
    });
  });

  it("records nothing after Decline, and does not ask again", async () => {
    render(<SessionReplay {...props} initialConsent={null} />);
    screen.getByRole("button", { name: "Decline" }).click();
    await vi.waitFor(() => expect(screen.queryByText(/May we record/)).toBeNull());
    expect(written[0]).toContain("=declined.u1;");
    cleanup();
    render(<SessionReplay {...props} initialConsent="declined" />);
    expect(screen.queryByText(/May we record/)).toBeNull();
    expect(h.start).not.toHaveBeenCalled();
  });

  it("stops on a page outside the list, resumes on one inside it, and stops when the workspace closes", () => {
    const { rerender, unmount } = render(<SessionReplay {...props} initialConsent="accepted" />);
    expect(h.start).toHaveBeenCalledTimes(1);
    h.stop.mockClear();
    h.path = "/payroll";
    rerender(<SessionReplay {...props} initialConsent="accepted" />);
    expect(h.stop).toHaveBeenCalledTimes(1);
    h.path = "/receipts/r1";
    rerender(<SessionReplay {...props} initialConsent="accepted" />);
    expect(h.start).toHaveBeenCalledTimes(2);
    h.stop.mockClear();
    unmount();
    expect(h.stop).toHaveBeenCalled();
  });
});

it("the choice can be changed later", async () => {
  render(<ReplayChoice userId="u1" initialConsent="accepted" />);
  screen.getByRole("button", { name: "Turn off" }).click();
  await vi.waitFor(() => expect(screen.getByRole("status").textContent).toContain("is off"));
  expect(written[0]).toContain("=declined.u1;");
  expect(h.refresh).toHaveBeenCalled();
});
