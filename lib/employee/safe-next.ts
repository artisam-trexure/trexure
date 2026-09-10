/**
 * Confine a post-login `next` redirect to the employee portal (#233).
 *
 * Guards against open redirects — a protocol-relative `//evil.com` or a path in
 * another persona's area falls back to `/portal`. The same rule as
 * `lib/receiver/safe-next.ts`, and separate from it on purpose: the two areas
 * must not be able to bounce a session into each other.
 */
export function sanitizeNext(next: string | undefined | null): string {
  if (typeof next !== "string" || next.startsWith("//")) return "/portal";
  if (next === "/portal" || next.startsWith("/portal/") || next.startsWith("/portal?")) return next;
  return "/portal";
}
