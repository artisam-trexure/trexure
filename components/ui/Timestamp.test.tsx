// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";

import { Timestamp } from "./Timestamp";
import { formatDate } from "@/lib/ui/format";

const ISO = "2026-12-24T07:55:00.000Z";
afterEach(cleanup);

it("labels the server-rendered time as UTC", () => {
  expect(renderToString(<Timestamp iso={ISO} />)).toContain("2026-12-24 07:55:00 UTC");
});

it("shows the reader's own time in the browser", () => {
  render(<Timestamp iso={ISO} />);
  expect(screen.getByText(formatDate(ISO)).getAttribute("title")).toBe(ISO);
});

it("shows a dash when there is no time yet", () => {
  render(<Timestamp iso={null} />);
  expect(screen.getByText("—")).toBeTruthy();
});
