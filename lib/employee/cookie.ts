/**
 * Employee-portal session cookie (#233).
 *
 * A third `__Host-` cookie, distinct from the tenant `SESSION_COOKIE_NAME` and
 * from `RECEIVER_SESSION_COOKIE_NAME`. Three personas, three cookies: an
 * employer's staff session must not open the employee portal, and an employee's
 * session must not open the workspace. Sharing one cookie and distinguishing by
 * a claim inside it is exactly how that boundary erodes.
 *
 * Dependency-free on purpose so the edge middleware can import it without
 * pulling in `server-only` code (prisma, node:crypto).
 */
export const EMPLOYEE_SESSION_COOKIE_NAME = "__Host-trexure_employee_session";
