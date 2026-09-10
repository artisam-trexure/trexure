// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));

const { ExecuteButton, RecomputeButton, ApproveButton } = await import("../[id]/_components/run-actions");

// vitest globals:false disables Testing Library's automatic cleanup.
afterEach(cleanup);

const fetchMock = vi.fn();
beforeEach(() => {
  refresh.mockClear();
  fetchMock.mockReset().mockResolvedValue({ ok: true, json: async () => ({}) });
  vi.stubGlobal("fetch", fetchMock);
});

/**
 * The controls on a payroll run (#246).
 *
 * The one that matters is Execute: it is the only irreversible action in the
 * stack, and #232 is explicit that a paid line is final.
 */
describe("ExecuteButton", () => {
  const props = { runId: "run_1", csrfToken: "tok", payableCount: 27, payableNet: "₱1,284,300.00" };

  it("does not pay on the first click", () => {
    render(<ExecuteButton {...props} />);
    fireEvent.click(screen.getByText("Execute run"));

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("states the amount and the headcount at the moment of commitment", () => {
    render(<ExecuteButton {...props} />);
    fireEvent.click(screen.getByText("Execute run"));

    // Not "are you sure?" — a generic prompt trains people to click through it.
    expect(screen.getByText("Pay ₱1,284,300.00 to 27 employees")).not.toBeNull();
    expect(screen.getByText(/cannot be undone/i)).not.toBeNull();
  });

  it("pays only on the confirm", async () => {
    render(<ExecuteButton {...props} />);
    fireEvent.click(screen.getByText("Execute run"));
    fireEvent.click(screen.getByText("Pay ₱1,284,300.00 to 27 employees"));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/payroll/runs/run_1/execute");
    expect(fetchMock.mock.calls[0]![1].headers["x-csrf-token"]).toBe("tok");
  });

  it("backs out without paying", () => {
    render(<ExecuteButton {...props} />);
    fireEvent.click(screen.getByText("Execute run"));
    fireEvent.click(screen.getByText("Cancel"));

    expect(screen.getByText("Execute run")).not.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says one employee, not 1 employees", () => {
    render(<ExecuteButton {...props} payableCount={1} payableNet="₱45,000.00" />);
    fireEvent.click(screen.getByText("Execute run"));
    expect(screen.getByText("Pay ₱45,000.00 to 1 employee")).not.toBeNull();
  });
});

describe("RecomputeButton", () => {
  it("re-posts the run's own period with its id", async () => {
    render(
      <RecomputeButton
        runId="run_1"
        periodStart="2026-05-01"
        periodEnd="2026-05-31"
        payDate="2026-06-05"
        csrfToken="tok"
      />,
    );
    fireEvent.click(screen.getByText("Recompute"));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/payroll/runs");
    expect(JSON.parse(init.body)).toEqual({
      runId: "run_1",
      periodStart: "2026-05-01",
      periodEnd: "2026-05-31",
      payDate: "2026-06-05",
    });
  });
});

describe("a missing CSRF token", () => {
  it("says the session is stale rather than reporting a refusal", async () => {
    // Without this the empty-token case is indistinguishable from a real
    // refusal, and sends the user looking in the wrong place.
    render(<ApproveButton runId="run_1" csrfToken="" />);
    fireEvent.click(screen.getByText("Approve run"));

    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/session looks stale/i));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
