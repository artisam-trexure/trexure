/**
 * Payroll run and line status presentation (#246).
 *
 * Kept as data rather than branching in the markup so the one distinction that
 * matters — a SKIPPED line is not an error — is stated once, where it can be
 * read, instead of implied by a colour chosen three components away.
 */
export type RunStatus =
  | "DRAFT"
  | "PENDING_APPROVAL"
  | "APPROVED"
  | "PROCESSING"
  | "COMPLETED"
  | "PARTIALLY_FAILED"
  | "CANCELLED";

export type LineStatus = "PENDING" | "PAID" | "FAILED" | "SKIPPED";

const NEUTRAL = "bg-surface-container-highest text-on-surface-variant";
const GOOD = "bg-primary/15 text-primary";
const WARN = "bg-tertiary/15 text-tertiary";
const BAD = "bg-error/15 text-error";

export const RUN_STATUS: Record<RunStatus, { label: string; classes: string; hint: string }> = {
  DRAFT: { label: "Draft", classes: NEUTRAL, hint: "Nothing has left the system. Recompute or approve." },
  PENDING_APPROVAL: { label: "Pending approval", classes: WARN, hint: "Waiting for a second person to approve." },
  APPROVED: { label: "Approved", classes: GOOD, hint: "Ready to execute." },
  PROCESSING: { label: "Processing", classes: WARN, hint: "Payouts are in flight." },
  COMPLETED: { label: "Completed", classes: GOOD, hint: "Every payable line was paid." },
  PARTIALLY_FAILED: { label: "Partially failed", classes: BAD, hint: "Some lines failed and can be retried individually." },
  CANCELLED: { label: "Cancelled", classes: NEUTRAL, hint: "This run was cancelled." },
};

export const LINE_STATUS: Record<LineStatus, { label: string; classes: string; hint: string }> = {
  PENDING: { label: "Pending", classes: NEUTRAL, hint: "Not paid yet." },
  PAID: { label: "Paid", classes: GOOD, hint: "" },
  FAILED: { label: "Failed", classes: BAD, hint: "" },
  // Not an error: #230 does not clamp a net that a repayment took to zero or
  // below, and there is nothing to disburse or retry.
  SKIPPED: { label: "Nothing to pay", classes: NEUTRAL, hint: "Net pay is not positive, so there was nothing to send." },
};
