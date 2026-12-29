/**
 * The pages session replay may record (#327). Everything else is off, including
 * pages added later: sign-in, invites, claims, the employee portal, proof links,
 * pool and batches, payroll, a person's details, settings and admin.
 *
 * Shared by the browser and tests: no server imports.
 */
const RECORDED: [template: string, path: RegExp][] = [
  ["/", /^\/$/],
  ["/payments", /^\/payments$/],
  ["/payments/new", /^\/payments\/new$/],
  ["/payments/[id]", /^\/payments\/[^/]+$/],
  ["/receipts/[id]", /^\/receipts\/[^/]+$/],
  ["/employees", /^\/employees$/],
  ["/employees/new", /^\/employees\/new$/],
  // Not /reports/payroll (payroll) nor /reports/disclosure (creates proof links).
  ["/reports", /^\/reports$/],
  ["/reports/fx", /^\/reports\/fx$/],
  ["/reports/yield", /^\/reports\/yield$/],
];

/** The page's address without ids ("/payments/[id]"), or null when it must not be recorded. */
export function recordedPage(pathname: string): string | null {
  return RECORDED.find(([, path]) => path.test(pathname))?.[0] ?? null;
}

/** An address as a recording may show it: no ids, no query, no fragment. */
export function replayUrl(url: string): string {
  try {
    const { origin, pathname } = new URL(url);
    return origin + (recordedPage(pathname) ?? "/other");
  } catch {
    return "/other";
  }
}
