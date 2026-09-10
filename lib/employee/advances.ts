import "server-only";

import { computeEligibility, requestAdvance, type AdvanceView, type EligibilityView } from "@/lib/hr/advances";
import type { SessionEmployee } from "./session";

/**
 * Requesting a salary advance from the employee portal (#249).
 *
 * A caller of the existing flow, not a second implementation of it:
 * `requestAdvance` already recomputes eligibility inside the same transaction
 * that creates the row, so two concurrent requests cannot both pass the
 * earned-wage cap. Re-checking here would be a weaker copy of that guarantee
 * sitting in front of the real one.
 *
 * What this module adds is the boundary: the employee comes from the SESSION,
 * so there is no `employeeId` in the request to substitute, and employment is
 * verified before anything is written.
 */

/** What the employee can ask for right now, and what it would cost them. */
export async function portalEligibility(session: SessionEmployee): Promise<EligibilityView> {
  return computeEligibility(session.tenantId, session.employeeId);
}

/**
 * File an advance for the session's own employee.
 *
 * Employment is verified by `requestAdvance` itself, inside the transaction and
 * under the employee row lock, so a termination landing mid-request cannot still
 * yield an advance. An employee who is not ACTIVE has no earned wage to advance
 * against, and a 409 saying so is a better answer than an eligibility of zero,
 * which reads like a cap.
 *
 * The amount is validated there too, by the same schema the HR route uses —
 * this door must not be weaker than that one.
 */
export async function requestPortalAdvance(
  session: SessionEmployee,
  amount: string,
): Promise<AdvanceView> {
  // `null` requester: the employee asked for this themselves.
  return requestAdvance(
    session.tenantId,
    null,
    { employeeId: session.employeeId, amount },
    new Date(),
    { requireActiveEmployee: true },
  );
}
