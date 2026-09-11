// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Hash } from "../Hash";

// vitest globals:false disables Testing Library's automatic cleanup.
afterEach(cleanup);

const ADDR = "GA6N25U5XQZKJ7ZWQ4FN3XJ2RY3M2P6E3BQ5LTXJGE7YQKQ4IBI3P6CQ"; // 56 chars

describe("Hash (#256)", () => {
  it("middle-truncates an identifier and keeps the full value in title", () => {
    render(<Hash value={ADDR} />);
    const el = screen.getByText("GA6N25U5…I3P6CQ");
    expect(el.getAttribute("title")).toBe(ADDR);
    expect(el.className).toContain("whitespace-nowrap");
  });

  it("renders the whole value with break-all when full", () => {
    render(<Hash value={ADDR} full />);
    const el = screen.getByText(ADDR);
    expect(el.className).toContain("break-all");
    expect(el.getAttribute("title")).toBeNull();
  });

  it("leaves short values and prose untouched", () => {
    render(<Hash value="SETTLED" />);
    expect(screen.getByText("SETTLED").getAttribute("title")).toBeNull();
    cleanup();
    render(<Hash value="Trexure HQ Corporation Limited Holdings" />);
    expect(screen.getByText("Trexure HQ Corporation Limited Holdings").className).toContain("break-all");
  });

  it("never truncates decoy / mask strings (the shielded Beat-1 rows)", () => {
    const decoy = "••••••••••••••••"; // 16 chars, no whitespace — longer than head+tail+1
    render(<Hash value={decoy} copy />);
    const el = screen.getByText(decoy);
    expect(el.getAttribute("title")).toBeNull();
    expect(el.getAttribute("data-full-value")).toBeNull();
  });

  it("still truncates identifier-shaped values with separators (intent ids, audit targets)", () => {
    render(<Hash value="employee:0f8fad5b-d9cb-469f-a165-70867728950e" />);
    expect(screen.getByText("employee…28950e").getAttribute("title")).toBe("employee:0f8fad5b-d9cb-469f-a165-70867728950e");
  });

  it("copy writes the COMPLETE value, not the ellipsised one", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<Hash value={ADDR} copy />);
    fireEvent.click(screen.getByRole("button", { name: "Copy full value" }));
    expect(writeText).toHaveBeenCalledWith(ADDR);
    expect(await screen.findByRole("button", { name: "Copied" })).not.toBeNull();
  });
});
