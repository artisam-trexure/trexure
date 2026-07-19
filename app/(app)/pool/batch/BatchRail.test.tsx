// @vitest-environment jsdom
import { afterEach, describe, it, expect } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";

import { BatchRail } from "./BatchRail";

afterEach(cleanup);

describe("BatchRail CSV import (#192)", () => {
  it("populates receiver rows from pasted CSV, replacing the empty starter row", () => {
    render(<BatchRail csrfToken="x" />);

    // Reveal the import panel and paste two rows.
    fireEvent.click(screen.getByText("Import CSV"));
    fireEvent.change(screen.getByLabelText(/Paste rows/i), {
      target: { value: "Alice, 5, alice@example.com\nBob, 7" },
    });
    fireEvent.click(screen.getByText("Add rows"));

    // Row 1 = Alice/5/email, row 2 = Bob/7 — the blank starter row is dropped.
    expect((screen.getByLabelText("Label for receiver 1") as HTMLInputElement).value).toBe("Alice");
    expect((screen.getByLabelText("Amount for receiver 1") as HTMLInputElement).value).toBe("5");
    expect((screen.getByLabelText("Email for receiver 1") as HTMLInputElement).value).toBe("alice@example.com");
    expect((screen.getByLabelText("Label for receiver 2") as HTMLInputElement).value).toBe("Bob");
    expect((screen.getByLabelText("Amount for receiver 2") as HTMLInputElement).value).toBe("7");
    expect(screen.getByText(/Imported 2 rows/)).toBeTruthy();
  });
});
